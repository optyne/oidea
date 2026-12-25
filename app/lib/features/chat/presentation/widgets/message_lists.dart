import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/network/api_error.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/search_text_controller.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../../shared/widgets/highlight_text.dart';
import '../../data/chat_api.dart';
import '../../models/chat_link.dart';
import '../../models/chat_models.dart';
import '../../state/message_actions.dart';
import '../../state/pinned_messages.dart';
import '../chat_ui.dart';

/// 頻道裡釘選的訊息；點了跳到那一則。
Future<void> showPinnedMessages(BuildContext context, Channel channel) =>
    _openAndJump(context, _PinnedDialog(channel: channel));

/// 在這個頻道裡找訊息；點了跳到那一則。
Future<void> showChannelSearch(BuildContext context, Channel channel) =>
    _openAndJump(context, _SearchDialog(channel: channel));

Future<void> _openAndJump(BuildContext context, Widget dialog) async {
  final m = await showDialog<ChatMessage>(context: context, builder: (_) => dialog);
  if (m != null && context.mounted) context.go(chatLink(m.channelId, messageId: m.id, threadId: m.parentId));
}

class _PinnedDialog extends ConsumerWidget {
  const _PinnedDialog({required this.channel});
  final Channel channel;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final pinned = ref.watch(pinnedMessagesProvider(channel.id));
    return ChatDialog(
      title: '${channel.title} 的釘選訊息',
      height: 520,
      child: pinned.when(
        skipLoadingOnReload: true,
        skipLoadingOnRefresh: true,
        skipError: true,
        loading: () => const LoadingWidget(),
        error: (e, _) => AppErrorWidget(
          message: apiErrorMessage(e, fallback: '釘選訊息載入失敗'),
          onRetry: () => ref.invalidate(pinnedMessagesProvider(channel.id)),
        ),
        data: (messages) => messages.isEmpty
            ? const _Hint(icon: Icons.push_pin_outlined, text: '還沒有釘選的訊息。\n滑到訊息上，按「更多動作」就能釘選。')
            : ListView.separated(
                itemCount: messages.length,
                separatorBuilder: (_, __) => const Divider(height: 1),
                itemBuilder: (context, i) => _MessageRow(
                  message: messages[i],
                  trailing: channel.isMember
                      ? ChatIconButton(
                          icon: Icons.push_pin,
                          label: '取消釘選',
                          color: pinColor,
                          onPressed: () => tryAction(
                            context,
                            () => ref.read(messageActionsProvider).setPinned(messages[i], pinned: false),
                          ),
                        )
                      : null,
                ),
              ),
      ),
    );
  }
}

class _SearchDialog extends ConsumerStatefulWidget {
  const _SearchDialog({required this.channel});
  final Channel channel;

  @override
  ConsumerState<_SearchDialog> createState() => _SearchDialogState();
}

class _SearchDialogState extends ConsumerState<_SearchDialog> {
  late final _text = SearchTextController(_search);

  /// 已經送出去找的字；慢回來的舊結果不會蓋掉新的。
  String _query = '';
  List<ChatMessage>? _results;
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _search(String query) async {
    setState(() {
      _query = query;
      _results = null;
      _error = null;
    });
    if (query.isEmpty) return;
    try {
      final results = await ref.read(chatApiProvider).search(widget.channel.id, query);
      if (mounted && _query == query) setState(() => _results = results);
    } catch (e) {
      if (mounted && _query == query) setState(() => _error = apiErrorMessage(e, fallback: '搜尋失敗，請再試一次'));
    }
  }

  @override
  Widget build(BuildContext context) => ChatDialog(
        title: '在 ${widget.channel.title} 裡搜尋',
        height: 560,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(OideaSpace.space5, 0, OideaSpace.space5, OideaSpace.space2),
              child: TextField(
                controller: _text,
                autofocus: true,
                onEditingComplete: _text.searchNow, // 不收起游標，可以接著改字
                textInputAction: TextInputAction.search,
                decoration: const InputDecoration(
                  hintText: '找訊息，也會找討論串裡的回覆',
                  prefixIcon: Icon(Icons.search),
                  isDense: true,
                ),
              ),
            ),
            Expanded(child: _body()),
          ],
        ),
      );

  Widget _body() {
    if (_error != null) return AppErrorWidget(message: _error!, onRetry: () => _search(_query));
    if (_query.isEmpty) return const _Hint(icon: Icons.search, text: '輸入關鍵字開始找');
    final results = _results;
    if (results == null) return const LoadingWidget();
    if (results.isEmpty) return _Hint(icon: Icons.search_off, text: '找不到「$_query」');
    return ListView.separated(
      itemCount: results.length,
      separatorBuilder: (_, __) => const Divider(height: 1),
      itemBuilder: (context, i) => _MessageRow(message: results[i], query: _query),
    );
  }
}

class _Hint extends StatelessWidget {
  const _Hint({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) => Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 36, color: context.mutedText),
            const SizedBox(height: OideaSpace.space3),
            Text(text, textAlign: TextAlign.center, style: OideaType.body.copyWith(color: context.mutedText)),
          ],
        ),
      );
}

/// 清單裡的一則訊息，整列可以點。
class _MessageRow extends StatelessWidget {
  const _MessageRow({required this.message, this.query = '', this.trailing});

  final ChatMessage message;
  final String query;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final m = message;
    final muted = OideaType.caption.copyWith(color: context.mutedText);
    return InkWell(
      onTap: () => Navigator.pop(context, m),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(OideaSpace.space5, OideaSpace.space25, OideaSpace.space3, OideaSpace.space25),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ExcludeSemantics(
              child: UserAvatar(avatarUrl: m.sender.avatarUrl, name: m.sender.displayName, radius: 14),
            ),
            const SizedBox(width: OideaSpace.space25),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: OideaSpace.space2,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Text(m.sender.displayName, style: OideaType.bodySm.copyWith(fontWeight: FontWeight.w600)),
                      Text(formatDayAndTime(m.createdAt), style: muted),
                      if (m.isReply) Text('討論串裡的回覆', style: muted),
                    ],
                  ),
                  const SizedBox(height: OideaSpace.space05),
                  HighlightText(m.plainText, query: query, maxLines: 3),
                ],
              ),
            ),
            if (trailing != null) trailing!,
          ],
        ),
      ),
    );
  }
}
