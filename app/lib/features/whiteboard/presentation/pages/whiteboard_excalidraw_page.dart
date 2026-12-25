import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/network/api_client.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../auth/providers/auth_provider.dart';
import '../../canvas_bridge.dart';
import '../../providers/whiteboard_provider.dart';
import '../widgets/canvas_frame_webview.dart'
    if (dart.library.js_interop) '../widgets/canvas_frame_iframe.dart';
import 'excalidraw_host_desktop.dart';

/// 放畫布的元件：網頁是 iframe、手機是內嵌瀏覽器。測試時換成假的。
final canvasFrameProvider = Provider<Widget Function(CanvasBridge bridge)>(
  (ref) => (bridge) => CanvasFrame(bridge: bridge),
);

/// 一頁白板。畫布是另外打包的小前端（canvas-web）；Windows、macOS、Linux 版開外部瀏覽器。
class WhiteboardExcalidrawPage extends StatelessWidget {
  const WhiteboardExcalidrawPage({super.key, required this.boardId, required this.pageId});

  final String boardId;
  final String pageId;

  @override
  Widget build(BuildContext context) {
    final embedded = kIsWeb ||
        defaultTargetPlatform == TargetPlatform.android ||
        defaultTargetPlatform == TargetPlatform.iOS;
    if (!embedded) return ExcalidrawDesktopHost(boardId: boardId, pageId: pageId);
    // 直接從一個白板換到另一個時，路由會沿用同一個元件：換一個 key 才會重新打開
    return _CanvasHost(key: ValueKey((boardId, pageId)), boardId: boardId, pageId: pageId);
  }
}

class _CanvasHost extends ConsumerStatefulWidget {
  const _CanvasHost({super.key, required this.boardId, required this.pageId});

  final String boardId;
  final String pageId;

  @override
  ConsumerState<_CanvasHost> createState() => _CanvasHostState();
}

class _CanvasHostState extends ConsumerState<_CanvasHost> {
  late final OpenCanvas _openCanvas;
  late final CanvasBridge _bridge;

  /// 使用者會在畫布裡換頁；畫布重新載入時要回到現在這一頁。
  late String _pageId = widget.pageId;
  String _theme = 'light';
  bool _saving = false;
  Future<bool>? _leaving;

  @override
  void initState() {
    super.initState();
    _openCanvas = ref.read(openCanvasProvider)..onLeave = _leave;
    final session = ref.read(authSessionProvider);
    _bridge = CanvasBridge(
      token: session.validAccessToken,
      init: _init,
      onPageChanged: _pageChanged,
    );
  }

  Map<String, Object?> _init() {
    final auth = ref.read(authStateProvider);
    return {
      'boardId': widget.boardId,
      'pageId': _pageId,
      'apiBase': ref.read(apiClientProvider).baseUrlForBridge,
      'user': {'id': auth.userId ?? '', 'displayName': auth.displayName ?? auth.email ?? ''},
      'theme': _theme,
    };
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _theme = Theme.of(context).brightness == Brightness.dark ? 'dark' : 'light';
    _bridge.setTheme(_theme);
  }

  @override
  void dispose() {
    // 直接換到另一個白板時，新的那個已經先登記了
    if (_openCanvas.onLeave == _leave) _openCanvas.onLeave = null;
    _bridge.dispose();
    super.dispose();
  }

  void _pageChanged(String pageId, String format) {
    if (!mounted) return;
    _pageId = pageId;
    if (format == 'pencilkit' && canEditHandwriting) {
      context.go('/whiteboard/pencil/${widget.boardId}/$pageId');
    } else if (kIsWeb) {
      // 網址跟著換，重新整理或複製網址才會回到同一頁
      SystemNavigator.routeInformationUpdated(
        uri: Uri(path: '/whiteboard/excalidraw/${widget.boardId}/$pageId'),
        replace: true,
      );
    }
  }

  /// 離開前先請畫布存好（包括縮圖）；存不了就問使用者。
  Future<bool> _leave() => _leaving ??= _saveAndAsk().whenComplete(() => _leaving = null);

  Future<bool> _saveAndAsk() async {
    setState(() => _saving = true);
    final saved = await _bridge.flush();
    if (!mounted) return true;
    setState(() => _saving = false);
    if (!saved && !await _confirmLeave()) return false;
    if (mounted) {
      // 列表與頁面格還在底下：縮圖和更新時間都變了
      ref.invalidate(whiteboardsProvider);
      ref.invalidate(whiteboardPagesProvider(widget.boardId));
    }
    return true;
  }

  Future<bool> _confirmLeave() async {
    final leave = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('還有內容沒存到伺服器'),
        content: const Text('沒存到的內容已經留在這台裝置上，下次打開這一頁會自動補存。\n在那之前，其他人看不到這些內容。'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, true), child: const Text('先離開')),
          FilledButton(onPressed: () => Navigator.pop(context, false), child: const Text('留在白板')),
        ],
      ),
    );
    return leave ?? false;
  }

  @override
  Widget build(BuildContext context) {
    final board = ref.watch(whiteboardProvider(widget.boardId)).valueOrNull;
    return PopScope(
      // 平板從左邊緣開始畫時，不可以變成滑動返回。要離開一律走路由，離開前會先存好
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) Navigator.of(context).pop();
      },
      child: Scaffold(
        appBar: AppBar(
          title: Text(board?['title'] as String? ?? '白板'),
          actions: [
            if (_saving)
              const Tooltip(
                message: '正在儲存',
                child: Padding(
                  padding: EdgeInsets.symmetric(horizontal: OideaSpace.space3),
                  child: SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                ),
              ),
            IconButton(
              icon: const Icon(Icons.grid_view_outlined),
              tooltip: '管理頁面',
              onPressed: () => context.go('/whiteboard/pages/${widget.boardId}'),
            ),
          ],
        ),
        body: Stack(
          fit: StackFit.expand,
          children: [
            ref.watch(canvasFrameProvider)(_bridge),
            ListenableBuilder(
              listenable: Listenable.merge([_bridge.ready, _bridge.failed]),
              builder: (context, _) => _bridge.ready.value || _bridge.failed.value
                  ? const SizedBox.shrink()
                  : ColoredBox(
                      color: Theme.of(context).colorScheme.surface,
                      child: const LoadingWidget(message: '正在開啟白板…'),
                    ),
            ),
          ],
        ),
      ),
    );
  }
}
