import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_theme.dart';
import '../../models/chat_link.dart';
import '../../models/chat_models.dart';
import '../../state/channel_list.dart';
import '../../state/chat_scope.dart';
import '../../state/message_actions.dart';
import '../chat_ui.dart';
import 'emoji_picker.dart';
import 'message_dialogs.dart';

/// 這則訊息的網址，貼給同事點了就會跳過來。只有網頁版有網址。
String? messageUrl(ChatMessage m) => kIsWeb
    ? '${Uri.base.removeFragment()}#${chatLink(m.channelId, messageId: m.id, threadId: m.parentId)}'
    : null;

void openThread(BuildContext context, ChatMessage m) => context.go(chatLink(m.channelId, threadId: m.id));

/// 選單裡的一項；做什麼都寫在 [run]。
class MessageMenuItem {
  const MessageMenuItem(this.icon, this.label, this.run, {this.danger = false});

  final IconData icon;
  final String label;
  final VoidCallback run;
  final bool danger;
}

/// 這個人對這則訊息可以做的事。滑鼠的「更多」選單與手機長按的清單共用。
List<MessageMenuItem> messageMenuItems(
  BuildContext context,
  WidgetRef ref,
  ChatMessage m, {
  required VoidCallback onEdit,
}) {
  final actions = ref.read(messageActionsProvider);
  final isMine = m.sender.id == ref.read(chatScopeProvider)?.userId;
  final canManage = ref.read(channelListProvider).byId(m.channelId)?.canManage ?? false;
  final text = m.content;
  final url = messageUrl(m);

  void copy(String value, String done) {
    Clipboard.setData(ClipboardData(text: value));
    showNotice(context, done);
  }

  Future<void> delete() async {
    final sure = await confirm(
      context,
      title: '刪除訊息',
      message: '刪除後所有人都看不到，也沒辦法復原。',
      action: '刪除',
      danger: true,
    );
    if (sure && context.mounted) await tryAction(context, () => actions.delete(m), fallback: '刪除失敗，請再試一次');
  }

  return [
    if (isMine && text != null) MessageMenuItem(Icons.edit_outlined, '編輯', onEdit),
    if (text != null) MessageMenuItem(Icons.copy_outlined, '複製文字', () => copy(m.plainText, '已複製')),
    if (url != null) MessageMenuItem(Icons.link, '複製連結', () => copy(url, '已複製連結')),
    MessageMenuItem(
      m.pinned ? Icons.push_pin : Icons.push_pin_outlined,
      m.pinned ? '取消釘選' : '釘選',
      () => tryAction(context, () => actions.setPinned(m, pinned: !m.pinned)),
    ),
    if (text != null)
      MessageMenuItem(Icons.forward_outlined, '轉發到其他頻道', () => showForwardDialog(context, m)),
    if (text != null)
      MessageMenuItem(Icons.task_alt_outlined, '轉成任務', () => showConvertToTaskDialog(context, m)),
    if (isMine || canManage) MessageMenuItem(Icons.delete_outline, '刪除', delete, danger: true),
  ];
}

Future<void> toggleReaction(BuildContext context, WidgetRef ref, ChatMessage m, String emoji) =>
    tryAction(context, () => ref.read(messageActionsProvider).toggleReaction(m, emoji), fallback: '表情沒有加上，請再試一次');

/// 滑過訊息時右上角的動作列。
class MessageActionBar extends ConsumerWidget {
  const MessageActionBar({
    super.key,
    required this.message,
    required this.inThread,
    required this.onEdit,
    required this.onMenuOpen,
  });

  static const height = 30.0;
  static const _button = 28.0;

  final ChatMessage message;
  final bool inThread;
  final VoidCallback onEdit;

  /// 選單開著時，滑鼠離開訊息也要留著這一列。
  final ValueChanged<bool> onMenuOpen;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Material(
      elevation: 2,
      color: Theme.of(context).colorScheme.surface,
      shape: RoundedRectangleBorder(
        borderRadius: OideaRadius.mdAll,
        side: BorderSide(color: context.hairline),
      ),
      child: SizedBox(
        height: height,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            for (final emoji in quickEmojis)
              Tooltip(
                message: '按 $emoji',
                child: InkWell(
                  borderRadius: OideaRadius.mdAll,
                  onTap: () => toggleReaction(context, ref, message, emoji),
                  child: SizedBox.square(
                    dimension: _button,
                    child: Center(child: Text(emoji, style: const TextStyle(fontSize: OideaFontSize.size15))),
                  ),
                ),
              ),
            EmojiButton(
              label: '加表情',
              size: _button,
              onOpenChanged: onMenuOpen,
              onPicked: (emoji) => toggleReaction(context, ref, message, emoji),
            ),
            if (!inThread)
              ChatIconButton(
                icon: Icons.forum_outlined,
                label: '在討論串回覆',
                size: _button,
                onPressed: () => openThread(context, message),
              ),
            PopupMenuButton<MessageMenuItem>(
              tooltip: '更多動作',
              icon: Icon(Icons.more_horiz, size: 17, color: context.mutedText),
              padding: EdgeInsets.zero,
              style: IconButton.styleFrom(
                fixedSize: const Size.square(_button),
                minimumSize: const Size.square(_button),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                shape: const RoundedRectangleBorder(borderRadius: OideaRadius.mdAll),
              ),
              onOpened: () => onMenuOpen(true),
              onCanceled: () => onMenuOpen(false),
              onSelected: (item) {
                onMenuOpen(false);
                item.run();
              },
              itemBuilder: (_) => [
                for (final item in messageMenuItems(context, ref, message, onEdit: onEdit))
                  PopupMenuItem(
                    value: item,
                    height: 38,
                    child: _MenuRow(item),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _MenuRow extends StatelessWidget {
  const _MenuRow(this.item);
  final MessageMenuItem item;

  @override
  Widget build(BuildContext context) {
    final color = item.danger ? context.dangerText : null;
    return Row(
      children: [
        Icon(item.icon, size: OideaSize.iconMd, color: color ?? context.mutedText),
        const SizedBox(width: OideaSpace.space3),
        Text(item.label, style: OideaType.body.copyWith(color: color)),
      ],
    );
  }
}

/// 手機長按訊息：從下方打開同一份清單。
Future<void> showMessageSheet(
  BuildContext context,
  WidgetRef ref,
  ChatMessage m, {
  required bool inThread,
  required VoidCallback onEdit,
}) async {
  final items = [
    if (!inThread) MessageMenuItem(Icons.forum_outlined, '在討論串回覆', () => openThread(context, m)),
    ...messageMenuItems(context, ref, m, onEdit: onEdit),
  ];
  final picked = await showModalBottomSheet<Object>(
    context: context,
    useRootNavigator: true,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (context) => SafeArea(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
              children: [
                for (final emoji in const ['👍', '❤️', '😂', '😮', '🎉', '🙏'])
                  IconButton(
                    tooltip: '按 $emoji',
                    icon: Text(emoji, style: const TextStyle(fontSize: OideaFontSize.size24)),
                    onPressed: () => Navigator.pop(context, emoji),
                  ),
              ],
            ),
            const Divider(),
            for (final item in items)
              ListTile(
                leading: Icon(item.icon, color: item.danger ? context.dangerText : null),
                title: Text(item.label, style: TextStyle(color: item.danger ? context.dangerText : null)),
                onTap: () => Navigator.pop(context, item),
              ),
          ],
        ),
      ),
    ),
  );
  if (!context.mounted) return;
  if (picked is MessageMenuItem) picked.run();
  if (picked is String) await toggleReaction(context, ref, m, picked);
}
