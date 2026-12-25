import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/network/api_error.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../../shared/widgets/message_body.dart';
import '../../../mentions/mention_markup.dart';
import '../../../mentions/mention_text_controller.dart';
import '../../../mentions/presentation/widgets/mention_input.dart';
import '../../models/chat_link.dart';
import '../../models/chat_models.dart';
import '../../state/chat_scope.dart';
import '../../state/composer.dart';
import '../../state/conversation.dart';
import '../../state/message_actions.dart';
import '../../state/people.dart';
import '../chat_ui.dart';
import 'message_attachments.dart';
import 'message_menu.dart';
import 'people_widgets.dart';

/// 一則訊息：頭像、名字、內容、附件、表情、回覆數；滑過時出現動作列，手機長按開選單。
class MessageTile extends ConsumerStatefulWidget {
  const MessageTile({
    super.key,
    required this.message,
    this.compact = false,
    this.highlighted = false,
    this.inThread = false,
    this.canAct = true,
    this.editor,
    required this.onEdit,
    required this.onEditDone,
  });

  final ChatMessage message;

  /// 正在編輯時是打到一半的內容，由列表保管：訊息捲出畫面再回來，字都還在。
  final MentionTextController? editor;
  final VoidCallback onEdit;
  final VoidCallback onEditDone;

  /// 接在同一個人的前一則後面，不重複頭像與名字。
  final bool compact;

  /// 剛從通知或搜尋跳過來的那一則。
  final bool highlighted;
  final bool inThread;

  /// 還沒加入的頻道只能看。
  final bool canAct;

  @override
  ConsumerState<MessageTile> createState() => _MessageTileState();
}

class _MessageTileState extends ConsumerState<MessageTile> {
  static const _avatarRadius = 18.0;

  bool _hovered = false;
  bool _menuOpen = false;

  bool get _editing => widget.editor != null;

  ConversationController get _conversation {
    final m = widget.message;
    return ref.read(conversationProvider((channelId: m.channelId, threadId: m.parentId)).notifier);
  }

  @override
  Widget build(BuildContext context) {
    final m = widget.message;
    final me = ref.watch(chatScopeProvider.select((s) => s?.userId)) ?? '';
    final mentioned = m.sender.id != me && mentionsMe(m.content, userId: me);
    final canAct = widget.canAct && !m.isLocal && !m.isDeleted;
    final showBar = canAct && !_editing && (_hovered || _menuOpen);

    return Semantics(
      container: true,
      explicitChildNodes: true,
      label: '${m.sender.displayName} ${formatTime(m.createdAt)}：${m.plainText}',
      child: MouseRegion(
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: GestureDetector(
          supportedDevices: const {PointerDeviceKind.touch, PointerDeviceKind.stylus},
          onLongPress: canAct && !_editing
              ? () => showMessageSheet(context, ref, m, inThread: widget.inThread, onEdit: widget.onEdit)
              : null,
          child: Stack(
            children: [
              AnimatedContainer(
                duration: const Duration(milliseconds: 120),
                constraints: const BoxConstraints(minHeight: MessageActionBar.height),
                color: widget.highlighted
                    ? pinColor.withValues(alpha: 0.22)
                    : mentioned
                        ? pinColor.withValues(alpha: _hovered ? 0.12 : 0.08)
                        : (_hovered || _menuOpen)
                            ? context.hoverFill
                            : context.hoverFill.withValues(alpha: 0),
                padding: EdgeInsets.fromLTRB(
                  OideaSpace.space4,
                  widget.compact ? OideaSpace.space05 : OideaSpace.space2,
                  OideaSpace.space4,
                  OideaSpace.space05,
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(width: _avatarRadius * 2, child: widget.compact ? _hoverTime() : _avatar()),
                    const SizedBox(width: OideaSpace.space25),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (!widget.compact) _header(),
                          _content(me),
                          if (!m.isDeleted && m.reactions.isNotEmpty) _ReactionRow(message: m, canAct: canAct),
                          if (m.replyCount > 0 && !widget.inThread) _repliesLink(),
                          if (m.status == SendStatus.failed) _failure(),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              if (showBar)
                Positioned(
                  top: 0,
                  right: OideaSpace.space3,
                  child: SelectionContainer.disabled(
                    child: MessageActionBar(
                      message: m,
                      inThread: widget.inThread,
                      onEdit: widget.onEdit,
                      onMenuOpen: (open) {
                        if (mounted) setState(() => _menuOpen = open);
                      },
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _avatar() {
    final sender = widget.message.sender;
    return Semantics(
      button: true,
      label: '${sender.displayName}的資料',
      excludeSemantics: true,
      onTap: () => showUserCard(context, ref, sender.id),
      child: GestureDetector(
        onTap: () => showUserCard(context, ref, sender.id),
        child: MouseRegion(
          cursor: SystemMouseCursors.click,
          child: UserAvatar(avatarUrl: sender.avatarUrl, name: sender.displayName, radius: _avatarRadius),
        ),
      ),
    );
  }

  /// 合併顯示的訊息，滑過時在左邊看得到時間。
  Widget _hoverTime() => Visibility.maintain(
        visible: _hovered,
        child: ExcludeSemantics(
          child: SelectionContainer.disabled(
            child: Padding(
              padding: const EdgeInsets.only(top: OideaSpace.space1),
              child: Text(
                formatTime(widget.message.createdAt),
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: OideaFontSize.size11, color: context.mutedText),
              ),
            ),
          ),
        ),
      );

  Widget _header() {
    final m = widget.message;
    return ExcludeSemantics(
      child: SelectionContainer.disabled(
        child: Row(
          children: [
            Flexible(
              child: GestureDetector(
                onTap: () => showUserCard(context, ref, m.sender.id),
                child: MouseRegion(
                  cursor: SystemMouseCursors.click,
                  child: Text(
                    m.sender.displayName,
                    overflow: TextOverflow.ellipsis,
                    style: OideaType.body.copyWith(fontWeight: FontWeight.w600),
                  ),
                ),
              ),
            ),
            const SizedBox(width: OideaSpace.space2),
            Tooltip(
              message: formatDayAndTime(m.createdAt),
              child: Text(formatTime(m.createdAt), style: OideaType.caption.copyWith(color: context.mutedText)),
            ),
            if (m.pinned) ...[
              const SizedBox(width: OideaSpace.space2),
              const Icon(Icons.push_pin, size: 12, color: pinColor),
              const SizedBox(width: OideaSpace.space05),
              Text('已釘選', style: OideaType.caption.copyWith(color: context.mutedText)),
            ],
          ],
        ),
      ),
    );
  }

  Widget _content(String me) {
    final m = widget.message;
    final muted = OideaType.body.copyWith(color: context.mutedText, fontStyle: FontStyle.italic);
    if (m.isDeleted) return ExcludeSemantics(child: Text('此訊息已刪除', style: muted));
    final editor = widget.editor;
    if (editor != null) {
      return SelectionContainer.disabled(child: _MessageEditor(m, text: editor, onClose: widget.onEditDone));
    }

    final content = m.content;
    // 內容已經念在整則的標籤裡；裡面有連結可以按時才另外留著。
    final hasLinks = content != null && RegExp(r'https?://|www\.|@|#|\]\(').hasMatch(content);
    return Opacity(
      opacity: m.status == SendStatus.sending ? 0.6 : 1,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (content != null)
            ExcludeSemantics(
              excluding: !hasLinks,
              child: MessageBody(
                content: content,
                myId: me,
                channels: content.contains('#') ? ref.watch(channelLinksProvider) : const {},
                onUserTap: (id) => showUserCard(context, ref, id),
                onChannelTap: (id) => context.go(chatLink(id)),
              ),
            ),
          if (m.editedAt != null)
            ExcludeSemantics(
              child: SelectionContainer.disabled(
                child: Text('（已編輯）', style: OideaType.caption.copyWith(color: context.mutedText)),
              ),
            ),
          if (m.whiteboardId != null)
            SelectionContainer.disabled(
              child: WhiteboardCard(
                whiteboardId: m.whiteboardId!,
                title: m.whiteboardTitle,
                deleted: m.whiteboardDeleted,
              ),
            ),
          if (m.files.isNotEmpty) SelectionContainer.disabled(child: MessageAttachments(message: m)),
          if (m.legacyFileName != null)
            ExcludeSemantics(
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.attach_file, size: OideaSize.iconSm, color: context.mutedText),
                  Flexible(child: Text('${m.legacyFileName}（舊附件，已無法開啟）', style: muted)),
                ],
              ),
            ),
        ],
      ),
    );
  }

  Widget _repliesLink() => SelectionContainer.disabled(
        child: Padding(
          padding: const EdgeInsets.only(top: OideaSpace.space05),
          child: TextButton.icon(
            onPressed: () => openThread(context, widget.message),
            icon: const Icon(Icons.forum_outlined, size: 14),
            label: Text('${widget.message.replyCount} 則回覆'),
            style: TextButton.styleFrom(
              foregroundColor: OideaTokens.accent,
              textStyle: OideaType.caption.copyWith(fontWeight: FontWeight.w600),
              padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space15, vertical: OideaSpace.space05),
              minimumSize: Size.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              shape: const RoundedRectangleBorder(borderRadius: OideaRadius.smAll),
            ),
          ),
        ),
      );

  Widget _failure() {
    final clientId = widget.message.clientId!;
    return SelectionContainer.disabled(
      child: Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        spacing: OideaSpace.space1,
        children: [
          Icon(Icons.error_outline, size: OideaSize.iconSm, color: context.dangerText),
          Semantics(
            liveRegion: true,
            child: Text(
              '沒有送出：${widget.message.sendError ?? '發生錯誤'}',
              style: OideaType.bodySm.copyWith(color: context.dangerText),
            ),
          ),
          TextButton(onPressed: () => _conversation.resend(clientId), child: const Text('重送')),
          TextButton(onPressed: () => _conversation.discard(clientId), child: const Text('刪除')),
        ],
      ),
    );
  }
}

/// 表情與按的人數；按一下加入或取消。
class _ReactionRow extends ConsumerWidget {
  const _ReactionRow({required this.message, required this.canAct});

  final ChatMessage message;
  final bool canAct;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final me = ref.watch(chatScopeProvider.select((s) => s?.userId));
    final names = ref.watch(userNamesProvider);
    String who(ReactionGroup g) =>
        [for (final id in g.userIds) id == me ? '你' : names[id] ?? '其他人'].join('、');
    return SelectionContainer.disabled(
      child: Padding(
        padding: const EdgeInsets.only(top: OideaSpace.space1, bottom: OideaSpace.space05),
        child: Wrap(
          spacing: OideaSpace.space1,
          runSpacing: OideaSpace.space1,
          children: [
            for (final g in ReactionGroup.group(message.reactions))
              Tooltip(
                message: '${who(g)} 按了 ${g.emoji}',
                excludeFromSemantics: true,
                child: Semantics(
                  button: canAct,
                  selected: g.includes(me),
                  label: '${g.emoji} ${g.count}，${who(g)}',
                  excludeSemantics: true,
                  onTap: canAct ? () => toggleReaction(context, ref, message, g.emoji) : null,
                  child: Material(
                    color: g.includes(me)
                        ? OideaTokens.accent.withValues(alpha: 0.15)
                        : Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.05),
                    shape: RoundedRectangleBorder(
                      borderRadius: OideaRadius.lgAll,
                      side: g.includes(me)
                          ? BorderSide(color: OideaTokens.accent.withValues(alpha: 0.4))
                          : BorderSide.none,
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: canAct ? () => toggleReaction(context, ref, message, g.emoji) : null,
                      child: Padding(
                        padding:
                            const EdgeInsets.symmetric(horizontal: OideaSpace.space2, vertical: OideaSpace.space05),
                        child: Text(
                          '${g.emoji} ${g.count}',
                          style: OideaType.bodySm.copyWith(color: g.includes(me) ? OideaTokens.accent : null),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// 在原地編輯自己的訊息。存好才關；失敗時打的字還在。
class _MessageEditor extends ConsumerStatefulWidget {
  const _MessageEditor(this.message, {required this.text, required this.onClose});

  final ChatMessage message;
  final MentionTextController text;
  final VoidCallback onClose;

  @override
  ConsumerState<_MessageEditor> createState() => _MessageEditorState();
}

class _MessageEditorState extends ConsumerState<_MessageEditor> {
  bool _busy = false;
  String? _error;

  Future<void> _save() async {
    final content = widget.text.markup.trim();
    if (_busy) return;
    if (content == widget.message.content) return widget.onClose();
    final problem = content.isEmpty
        ? '訊息不能是空的，要拿掉請用「刪除」'
        : content.length > ComposerController.maxLength
            ? '訊息太長了（上限 ${ComposerController.maxLength} 字）'
            : null;
    setState(() {
      _error = problem;
      _busy = problem == null;
    });
    if (problem != null) return;
    try {
      await ref.read(messageActionsProvider).edit(widget.message, content);
      if (mounted) widget.onClose();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = apiErrorMessage(e, fallback: '儲存失敗，請再試一次');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: OideaSpace.space1),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          MentionInput(
            controller: widget.text,
            candidates: ref.watch(mentionCandidatesProvider(widget.message.channelId)),
            allowEveryone: true,
            autofocus: true,
            onSubmit: _save,
            onEscape: widget.onClose,
            decoration: const InputDecoration(labelText: '編輯訊息', isDense: true),
          ),
          if (_error != null) ...[const SizedBox(height: OideaSpace.space1), InlineError(_error!)],
          const SizedBox(height: OideaSpace.space1),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              TextButton(onPressed: widget.onClose, child: const Text('取消')),
              const SizedBox(width: OideaSpace.space2),
              FilledButton(
                style: FilledButton.styleFrom(minimumSize: const Size(0, 34)),
                onPressed: _busy ? null : _save,
                child: const Text('儲存'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
