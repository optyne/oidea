import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/network/api_client.dart';
import '../../../../core/network/api_error.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/theme/context_colors.dart';
import '../../../../shared/feedback.dart';
import '../../../../shared/ime_guard.dart';
import '../../../../shared/search_text_controller.dart';
import '../../../../shared/time_format.dart';
import '../../../../shared/widgets/highlight_text.dart';
import '../../../chat/models/chat_link.dart';
import '../../../chat/models/chat_models.dart';
import '../../../files/file_links.dart';
import '../../../files/open_file.dart';
import '../../../mentions/mention_markup.dart';
import '../../../notes/providers/notes_providers.dart';
import '../../../workspace/providers/workspace_provider.dart';

/// 全站搜尋：訊息、任務、筆記、檔案。
///
/// Ctrl／⌘＋K 叫出，上下鍵選、Enter 打開、Esc 關閉。
Future<void> showCommandPalette(BuildContext context) async {
  // 從手機的選單打開時，那裡的 context 會跟著選單一起消失，所以用最外層的。
  final root = Navigator.of(context, rootNavigator: true).context;
  final hit = await showDialog<_Hit>(context: root, builder: (_) => const _Palette());
  if (hit != null && root.mounted) hit.open(root);
}

/// 一筆結果。
class _Hit {
  _Hit({
    required this.icon,
    required this.color,
    required this.title,
    required this.source,
    this.snippet,
    required this.open,
  });

  final IconData icon;
  final Color color;
  final String title;

  /// 在哪裡找到的，例如「#一般 · 今天 15:20」。
  final String source;
  final String? snippet;
  final void Function(BuildContext root) open;

  /// 用鍵盤選到畫面外的結果時，捲過去用的。
  final rowKey = GlobalKey();
}

List<_Hit> _readHits(Map<String, dynamic> response) {
  Iterable<Map<String, dynamic>> rows(String key) =>
      (response[key] is List ? response[key] as List : const []).whereType<Map<String, dynamic>>();
  String? text(Object? v) => v is String && v.isNotEmpty ? v : null;

  _Hit message(Map<String, dynamic> m) {
    final channel = text(m['channelName']) ?? '';
    final time = DateTime.tryParse(text(m['createdAt']) ?? '');
    return _Hit(
      icon: Icons.chat_bubble_outline,
      color: const Color(0xFF2563EB),
      title: text(m['senderName']) ?? '訊息',
      source: [
        // 私訊裡沒有其他叫得出名字的人時，後端的 channelName 就是「私訊」兩個字。
        if (m['channelType'] != 'dm')
          '#$channel'
        else if (channel.isEmpty || channel == '私訊')
          '私訊'
        else
          '私訊 · $channel',
        if (time != null) formatDayAndTime(time),
      ].join(' · '),
      snippet: plainMentions(text(m['snippet']) ?? ''),
      open: (root) => root.go(chatLink('${m['channelId']}', messageId: text(m['id']), threadId: text(m['parentId']))),
    );
  }

  _Hit task(Map<String, dynamic> t) => _Hit(
        icon: Icons.check_circle_outline,
        color: const Color(0xFF059669),
        title: text(t['title']) ?? '未命名的任務',
        source: ['任務', if (text(t['projectName']) != null) t['projectName']].join(' · '),
        snippet: text(t['snippet']),
        open: (root) => root.go('/projects/board/${t['projectId']}/task/${t['id']}'),
      );

  _Hit page(Map<String, dynamic> p) {
    final isDatabase = p['kind'] == 'database';
    return _Hit(
      icon: isDatabase ? Icons.table_chart_outlined : Icons.article_outlined,
      color: const Color(0xFF7C3AED),
      title: [if (text(p['icon']) != null) p['icon'], text(p['title']) ?? '未命名的筆記'].join(' '),
      source: isDatabase ? '資料庫' : '筆記',
      open: (root) {
        ProviderScope.containerOf(root, listen: false).read(selectedPageIdProvider.notifier).state = text(p['id']);
        root.go('/notes');
      },
    );
  }

  _Hit file(Map<String, dynamic> json) {
    final f = ChatFile.fromJson(json);
    return _Hit(
      icon: fileIcon(f.fileType),
      color: fileColor(f.fileType),
      title: f.fileName,
      source: '檔案 · ${formatFileSize(f.fileSize)}',
      open: (root) => tryAction(root, () => openFile(root, f), fallback: '檔案打不開，請稍後再試'),
    );
  }

  return [
    ...rows('messages').map(message),
    ...rows('tasks').map(task),
    ...rows('pages').map(page),
    ...rows('files').map(file),
  ];
}

class _Palette extends ConsumerStatefulWidget {
  const _Palette();

  @override
  ConsumerState<_Palette> createState() => _PaletteState();
}

class _PaletteState extends ConsumerState<_Palette> {
  late final _text = SearchTextController(_search);

  /// 正在找的字；慢回來的舊結果不會蓋掉新的。
  String _query = '';
  ({String query, List<_Hit> hits})? _found;
  String? _error;
  int _selected = 0;

  bool get _searching => _query.isNotEmpty && _error == null && _found?.query != _query;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _search(String query) async {
    setState(() {
      _query = query;
      _error = null;
      if (query.isEmpty) _found = null;
    });
    if (query.isEmpty) return;
    final workspaceId = ref.read(currentWorkspaceIdProvider);
    if (workspaceId == null) return setState(() => _error = '還沒有加入工作空間，沒有東西可以找');
    try {
      final response = await ref.read(apiClientProvider).search(workspaceId: workspaceId, query: query);
      if (!mounted || query != _query) return;
      setState(() {
        _found = (query: query, hits: _readHits(response));
        _selected = 0;
      });
    } catch (e) {
      if (mounted && query == _query) setState(() => _error = apiErrorMessage(e, fallback: '搜尋失敗，請再試一次'));
    }
  }

  KeyEventResult _onKey(FocusNode _, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    if (_text.ime.owns(event)) return KeyEventResult.skipRemainingHandlers;
    final hits = _found?.hits ?? const <_Hit>[];
    final key = event.logicalKey;

    final step = key == LogicalKeyboardKey.arrowDown ? 1 : (key == LogicalKeyboardKey.arrowUp ? -1 : 0);
    if (step != 0) {
      if (hits.isEmpty) return KeyEventResult.handled;
      setState(() => _selected = (_selected + step) % hits.length);
      final row = hits[_selected].rowKey.currentContext;
      if (row != null) {
        Scrollable.ensureVisible(
          row,
          alignmentPolicy:
              step > 0 ? ScrollPositionAlignmentPolicy.keepVisibleAtEnd : ScrollPositionAlignmentPolicy.keepVisibleAtStart,
        );
      }
      return KeyEventResult.handled;
    }

    if (ImeGuard.isEnter(key)) {
      if (event is! KeyDownEvent) return KeyEventResult.handled;
      // 畫面上還是上一次的結果時，先找新的，不要開錯。
      if (_found?.query == _text.query && hits.isNotEmpty) {
        Navigator.pop(context, hits[_selected]);
      } else {
        _text.searchNow();
      }
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) => Dialog(
        alignment: Alignment.topCenter,
        insetPadding: const EdgeInsets.symmetric(horizontal: OideaSpace.space6, vertical: 80),
        clipBehavior: Clip.antiAlias,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 640, maxHeight: 500),
          child: Focus(
            onKeyEvent: _onKey,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                TextField(
                  controller: _text,
                  autofocus: true,
                  decoration: InputDecoration(
                    filled: false,
                    hintText: '搜尋訊息、任務、筆記、檔案',
                    prefixIcon: const Icon(Icons.search),
                    suffixIcon: _searching
                        ? const Padding(
                            padding: EdgeInsets.all(OideaSpace.space35),
                            child: SizedBox.square(dimension: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                          )
                        : IconButton(
                            icon: const Icon(Icons.close),
                            tooltip: '關閉搜尋',
                            onPressed: () => Navigator.pop(context),
                          ),
                  ),
                ),
                const Divider(height: 1),
                Flexible(child: _results(context)),
              ],
            ),
          ),
        ),
      );

  Widget _results(BuildContext context) {
    if (_error != null) {
      return _Hint(_error!, action: _query.isEmpty ? null : () => _search(_query));
    }
    if (_query.isEmpty) return const _Hint('輸入關鍵字開始找。用上下鍵選，按 Enter 打開。');
    final found = _found;
    if (found == null) return const _Hint('搜尋中…');
    if (found.hits.isEmpty) return _Hint('找不到「${found.query}」');
    return SingleChildScrollView(
      padding: const EdgeInsets.symmetric(vertical: OideaSpace.space1),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (i, hit) in found.hits.indexed)
            _HitRow(
              hit,
              key: hit.rowKey,
              query: found.query,
              selected: i == _selected,
              onHover: () => setState(() => _selected = i),
              onTap: () => Navigator.pop(context, hit),
            ),
        ],
      ),
    );
  }
}

class _Hint extends StatelessWidget {
  const _Hint(this.text, {this.action});

  final String text;
  final VoidCallback? action;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.all(OideaSpace.space5),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Semantics(
              liveRegion: true,
              child: Text(text, style: OideaType.body.copyWith(color: context.mutedText)),
            ),
            if (action != null) TextButton(onPressed: action, child: const Text('重試')),
          ],
        ),
      );
}

class _HitRow extends StatelessWidget {
  const _HitRow(
    this.hit, {
    super.key,
    required this.query,
    required this.selected,
    required this.onHover,
    required this.onTap,
  });

  final _Hit hit;
  final String query;
  final bool selected;
  final VoidCallback onHover;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        selected: selected,
        child: InkWell(
          canRequestFocus: false,
          onTap: onTap,
          onHover: (over) => over ? onHover() : null,
          child: Container(
            color: selected ? OideaTokens.accent.withValues(alpha: 0.1) : null,
            padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space4, vertical: OideaSpace.space25),
            child: Row(
              children: [
                Icon(hit.icon, size: OideaSize.iconMd, color: hit.color),
                const SizedBox(width: OideaSpace.space3),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(hit.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: OideaType.label),
                      if (hit.snippet?.isNotEmpty ?? false)
                        HighlightText(hit.snippet!, query: query, maxLines: 2, style: OideaType.bodySm),
                      Text(
                        hit.source,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: OideaType.caption.copyWith(color: context.mutedText),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      );
}
