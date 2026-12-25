import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:pencil_canvas/pencil_canvas.dart';

import '../../../../core/network/api_client.dart';
import '../../../../core/theme/app_theme.dart';
import '../../providers/whiteboard_provider.dart';

/// PencilKit 手寫頁，只在 iPhone、iPad 使用；其他裝置由畫布顯示這一頁的縮圖。
///
/// 存檔策略（spec §3/§4）：
/// - 筆畫停 2 秒 → 自動存
/// - 離開頁面（返回、點側欄都算）→ 強制存（擋可取消 spinner）
/// - 失敗 → 指數退避重試（5s/10s/20s/40s，上限 60s），「未同步」橫幅
/// - 縮圖節流：距上次成功上傳 ≥30 秒才夾帶
class WhiteboardPencilPage extends ConsumerStatefulWidget {
  const WhiteboardPencilPage({super.key, required this.boardId, required this.pageId});

  final String boardId;
  final String pageId;

  @override
  ConsumerState<WhiteboardPencilPage> createState() => _WhiteboardPencilPageState();
}

class _WhiteboardPencilPageState extends ConsumerState<WhiteboardPencilPage> {
  PencilCanvasController? _controller;
  Uint8List? _initialDrawing;
  bool _loading = true;
  int _generation = 0; // 每一筆畫 +1
  int _savedGeneration = 0; // 最近一次成功存檔時快照的世代
  bool get _dirty => _generation != _savedGeneration;
  bool _loadFailed = false;
  Future<bool>? _inFlight;
  bool _outOfSync = false;
  bool _fingerDrawing = false;
  Timer? _debounce;
  Timer? _retry;
  int _retrySeconds = 5;
  DateTime _lastThumbnailAt = DateTime.fromMillisecondsSinceEpoch(0);
  late final OpenCanvas _openCanvas;

  @override
  void initState() {
    super.initState();
    _openCanvas = ref.read(openCanvasProvider)..onLeave = _leave;
    _load();
  }

  @override
  void dispose() {
    // 直接換到另一頁時，新的那一頁已經先登記了
    if (_openCanvas.onLeave == _leave) _openCanvas.onLeave = null;
    _debounce?.cancel();
    _retry?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _loadFailed = false; });
    try {
      final page =
          await ref.read(apiClientProvider).getWhiteboardPage(widget.boardId, widget.pageId);
      final b64 = page['drawing'] as String?;
      if (!mounted) return;
      setState(() {
        _initialDrawing = b64 == null ? null : base64Decode(b64);
        _loading = false;
      });
    } catch (e) {
      if (mounted) setState(() { _loading = false; _loadFailed = true; });
    }
  }

  void _onDrawingChanged() {
    _generation++;
    _debounce?.cancel();
    _debounce = Timer(const Duration(seconds: 2), _save);
  }

  /// Single-flight：進行中就等它完成；完成後若期間又有新筆畫，補存一輪。
  /// 這保證 (a) 存檔中落筆不會遺失、(b) 離開頁面的強制存等的是「真正的」結果。
  /// 失敗就停下來回報，之後由 [_retry] 隔一段時間再試。
  Future<bool> _save() async {
    var ok = true;
    while (ok && _dirty && mounted) {
      ok = await (_inFlight ??= _doSave().whenComplete(() => _inFlight = null));
    }
    return ok && !_dirty;
  }

  /// 存一次目前的筆跡，回傳有沒有存成功。
  Future<bool> _doSave() async {
    final controller = _controller;
    if (controller == null) return false;
    final gen = _generation; // 在 getDrawing 前快照：之後落的筆只會讓 dirty 維持 true（多存，不漏存）
    try {
      final ink = await controller.getDrawing();
      final includeThumbnail =
          DateTime.now().difference(_lastThumbnailAt) > const Duration(seconds: 30);
      final thumbnail = includeThumbnail ? await controller.renderThumbnail() : null;

      await ref.read(apiClientProvider).saveWhiteboardPage(
            widget.boardId,
            widget.pageId,
            drawingBase64: base64Encode(ink),
            thumbnailBase64:
                (thumbnail != null && thumbnail.isNotEmpty) ? base64Encode(thumbnail) : null,
          );
      if (includeThumbnail) _lastThumbnailAt = DateTime.now();
      _savedGeneration = gen;
      _retrySeconds = 5;
      _retry?.cancel();
      if (mounted) setState(() => _outOfSync = false);
      return true;
    } catch (e) {
      if (mounted) {
        setState(() => _outOfSync = true);
        _retry?.cancel();
        _retry = Timer(Duration(seconds: _retrySeconds), _save);
        _retrySeconds = (_retrySeconds * 2).clamp(5, 60);
      }
      return false;
    }
  }

  /// 離開前強制存檔；失敗時讓使用者選擇重試、留下或放棄。回傳可不可以離開。
  Future<bool> _leave() async {
    if (_dirty) {
      final leave = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (context) => _SavingDialog(save: _save),
      );
      if (leave != true) return false;
    }
    if (mounted) {
      // 列表與頁面格還在底下：縮圖和更新時間都變了
      ref.invalidate(whiteboardsProvider);
      ref.invalidate(whiteboardPagesProvider(widget.boardId));
    }
    return true;
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return Scaffold(
        appBar: AppBar(title: const Text('手寫頁')),
        body: const Center(child: CircularProgressIndicator()),
      );
    }
    if (_loadFailed) {
      // 載入失敗絕不能當成空白頁進入編輯 —— 後續自動存檔會蓋掉伺服器上的內容
      return Scaffold(
        appBar: AppBar(title: const Text('手寫頁')),
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Text('頁面載入失敗'),
              const SizedBox(height: OideaSpace.space3),
              FilledButton(onPressed: _load, child: const Text('重試')),
            ],
          ),
        ),
      );
    }
    return PopScope(
      // 從左邊緣開始寫時，不可以變成滑動返回。要離開一律走路由，離開前會先存好
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) Navigator.of(context).pop();
      },
      child: Scaffold(
        appBar: AppBar(
          title: const Text('手寫頁'),
          actions: [
            if (_outOfSync)
              const Padding(
                padding: EdgeInsets.only(right: OideaSpace.space2),
                child: Chip(
                  label: Text('未同步', style: OideaType.caption),
                  avatar: Icon(Icons.sync_problem, size: OideaSize.iconSm),
                ),
              ),
            IconButton(
              icon: const Icon(Icons.undo),
              tooltip: '復原',
              onPressed: () => _controller?.undo(),
            ),
            IconButton(
              icon: const Icon(Icons.redo),
              tooltip: '重做',
              onPressed: () => _controller?.redo(),
            ),
            IconButton(
              icon: Icon(_fingerDrawing ? Icons.touch_app : Icons.draw),
              tooltip: _fingerDrawing ? '目前：手指可畫' : '目前：僅 Pencil（防手掌）',
              onPressed: () async {
                setState(() => _fingerDrawing = !_fingerDrawing);
                await _controller?.setFingerDrawing(_fingerDrawing);
              },
            ),
            IconButton(
              icon: const Icon(Icons.grid_view_outlined),
              tooltip: '管理頁面',
              onPressed: () => context.go('/whiteboard/pages/${widget.boardId}'),
            ),
          ],
        ),
        body: PencilCanvasView(
          initialDrawing: _initialDrawing,
          fingerDrawing: _fingerDrawing,
          onCreated: (c) => _controller = c,
          onDrawingChanged: _onDrawingChanged,
        ),
      ),
    );
  }
}

/// 強制存檔對話框：進來就開始存，成功自動關閉（回 true），
/// 失敗顯示重試/留下/放棄（放棄也回 true：可以離開）。
class _SavingDialog extends StatefulWidget {
  const _SavingDialog({required this.save});

  final Future<bool> Function() save;

  @override
  State<_SavingDialog> createState() => _SavingDialogState();
}

class _SavingDialogState extends State<_SavingDialog> {
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _attempt();
  }

  Future<void> _attempt() async {
    setState(() => _failed = false);
    final ok = await widget.save();
    if (!mounted) return;
    if (ok) {
      Navigator.of(context).pop(true);
    } else {
      setState(() => _failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(_failed ? '存檔失敗' : '存檔中…'),
      content: _failed
          ? const Text('筆跡尚未同步到伺服器。')
          : const SizedBox(
              height: OideaSpace.space10,
              child: Center(child: CircularProgressIndicator())),
      actions: _failed
          ? [
              TextButton(
                onPressed: () => Navigator.of(context).pop(true),
                style: TextButton.styleFrom(foregroundColor: Theme.of(context).colorScheme.error),
                child: const Text('放棄這些筆跡並離開'),
              ),
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: const Text('留在頁面'),
              ),
              FilledButton(onPressed: _attempt, child: const Text('重試')),
            ]
          : [
              TextButton(
                onPressed: () => Navigator.of(context).pop(false),
                child: const Text('取消'),
              ),
            ],
    );
  }
}
