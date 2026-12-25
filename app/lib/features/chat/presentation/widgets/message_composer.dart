import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/network/api_error.dart';
import '../../../../core/network/socket_service.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../files/file_links.dart';
import '../../../mentions/mention_text_controller.dart';
import '../../../mentions/presentation/widgets/mention_input.dart';
import '../../data/chat_api.dart';
import '../../models/chat_models.dart';
import '../../platform/pick_files.dart';
import '../../state/channel_list.dart';
import '../../state/chat_scope.dart';
import '../../state/composer.dart';
import '../../state/conversation.dart';
import '../../state/people.dart';
import '../../state/typing.dart';
import '../chat_ui.dart';
import 'emoji_picker.dart';

/// 打字、加附件、送出。頻道與討論串各有一個，草稿各自保留。
class MessageComposer extends ConsumerStatefulWidget {
  const MessageComposer({super.key, required this.conversation, this.autofocus = false, this.onFocused});

  final ConversationKey conversation;
  final bool autofocus;

  /// 使用者把游標放進來了；貼上的檔案要給最後用的那一個輸入框。
  final VoidCallback? onFocused;

  @override
  ConsumerState<MessageComposer> createState() => _MessageComposerState();
}

enum _Add { file, whiteboard }

class _MessageComposerState extends ConsumerState<MessageComposer> {
  final _focus = FocusNode();
  late final ComposerController _composer;

  /// 「正在輸入」只有頻道才有。
  TypingSender? _typing;
  String _lastText = '';

  ConversationKey get _key => widget.conversation;
  bool get _isThread => _key.threadId != null;
  MentionTextController get _text => _composer.text;

  @override
  void initState() {
    super.initState();
    _composer = ref.read(composerProvider(_key).notifier);
    if (!_isThread) _typing = TypingSender(ref.read(socketProvider), _key.channelId);
    _lastText = _text.text;
    _text.addListener(_onText);
    _focus.addListener(() {
      if (_focus.hasFocus) widget.onFocused?.call();
    });
  }

  @override
  void dispose() {
    _text.removeListener(_onText);
    _typing?.stop();
    _focus.dispose();
    super.dispose();
  }

  void _onText() {
    if (_text.text == _lastText) return; // 只是移動游標
    _lastText = _text.text;
    _lastText.trim().isEmpty ? _typing?.stop() : _typing?.typing();
  }

  void _send() {
    _composer.submit((content, files) {
      ref.read(conversationProvider(_key).notifier).send(content: content, files: files);
    });
    _focus.requestFocus();
  }

  Future<void> _add(_Add what) async {
    switch (what) {
      case _Add.file:
        await tryAction(context, fallback: '讀不到檔案，請再試一次', () async {
          _composer.addFiles(await ref.read(pickFilesProvider)());
        });
      case _Add.whiteboard:
        final board = await showDialog<_Whiteboard>(
          context: context,
          builder: (_) => _NewWhiteboardDialog(target: _targetName(_channel)),
        );
        if (board == null || !mounted) return;
        ref.read(conversationProvider(_key).notifier).send(
              type: MessageType.whiteboard,
              metadata: {'whiteboardId': board.id, 'title': board.title},
            );
    }
    if (mounted) _focus.requestFocus();
  }

  Channel? get _channel => ref.read(channelListProvider).byId(_key.channelId);

  String _targetName(Channel? channel) => _isThread ? '這個討論串' : channel?.title ?? '這裡';

  @override
  Widget build(BuildContext context) {
    final channel = ref.watch(channelListProvider.select((s) {
      final c = s.byId(_key.channelId);
      return c == null ? null : (title: c.title, isGroup: !c.isDm || c.dmUsers.length > 1, isDm: c.isDm);
    }));
    final state = ref.watch(composerProvider(_key));
    final hint = _isThread
        ? '回覆討論串'
        : channel == null
            ? '傳訊息'
            : '傳訊息${channel.isDm ? '給 ' : '到 '}${channel.title}';

    // 點表情、送出這些按鈕時，游標要留在輸入框裡。
    return TextFieldTapRegion(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(OideaSpace.space4, 0, OideaSpace.space4, OideaSpace.space3),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            _isThread ? const SizedBox(height: OideaSpace.space2) : _TypingLine(channelId: _key.channelId),
            Material(
              color: Theme.of(context).colorScheme.surface,
              clipBehavior: Clip.antiAlias,
              shape: RoundedRectangleBorder(
                borderRadius: OideaRadius.lgAll,
                side: BorderSide(color: context.isDark ? OideaTokens.darkInputBorder : OideaTokens.lightInputBorder),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (state.notice != null)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(OideaSpace.space3, OideaSpace.space2, OideaSpace.space3, 0),
                      child: InlineError(state.notice!),
                    ),
                  if (state.attachments.isNotEmpty) _AttachmentStrip(state.attachments, controller: _composer),
                  _inputRow(hint, allowEveryone: channel?.isGroup ?? false),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _inputRow(String hint, {required bool allowEveryone}) => Padding(
        padding: const EdgeInsets.all(OideaSpace.space1),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            _addMenu(),
            Expanded(
              child: MentionInput(
                controller: _text,
                focusNode: _focus,
                autofocus: widget.autofocus,
                candidates: ref.watch(mentionCandidatesProvider(_key.channelId)),
                allowEveryone: allowEveryone,
                style: OideaType.body,
                onSubmit: _send,
                decoration: InputDecoration(
                  hintText: hint,
                  hintMaxLines: 1,
                  isDense: true,
                  filled: false,
                  border: InputBorder.none,
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  contentPadding: const EdgeInsets.symmetric(horizontal: OideaSpace.space2, vertical: OideaSpace.space2),
                ),
              ),
            ),
            EmojiButton(
              label: '插入表情',
              icon: Icons.emoji_emotions_outlined,
              size: 36,
              onPicked: (emoji) {
                _text.insert(emoji);
                _focus.requestFocus();
              },
            ),
            const SizedBox(width: OideaSpace.space1),
            ListenableBuilder(
              listenable: _text,
              builder: (context, _) {
                final ready = _composer.hasContent;
                return IconButton.filled(
                  icon: const Icon(Icons.send_rounded, size: 18),
                  tooltip: '送出',
                  onPressed: ready ? _send : null,
                  constraints: const BoxConstraints.tightFor(width: 36, height: 36),
                  padding: EdgeInsets.zero,
                  style: IconButton.styleFrom(
                    minimumSize: const Size.square(36),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    shape: const RoundedRectangleBorder(borderRadius: OideaRadius.mdAll),
                  ),
                );
              },
            ),
          ],
        ),
      );

  Widget _addMenu() => PopupMenuButton<_Add>(
        tooltip: '加入檔案或白板',
        icon: Icon(Icons.add_circle_outline, size: OideaSize.iconMd, color: context.mutedText),
        padding: EdgeInsets.zero,
        style: IconButton.styleFrom(
          fixedSize: const Size.square(36),
          minimumSize: const Size.square(36),
          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          shape: const RoundedRectangleBorder(borderRadius: OideaRadius.mdAll),
        ),
        onSelected: _add,
        itemBuilder: (_) => const [
          PopupMenuItem(
            value: _Add.file,
            child: ListTile(dense: true, leading: Icon(Icons.attach_file), title: Text('上傳檔案')),
          ),
          PopupMenuItem(
            value: _Add.whiteboard,
            child: ListTile(dense: true, leading: Icon(Icons.draw_outlined), title: Text('新增白板')),
          ),
        ],
      );
}

/// 「某某 正在輸入…」。高度固定，出現時不會把訊息往上推。
class _TypingLine extends ConsumerWidget {
  const _TypingLine({required this.channelId});
  final String channelId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final me = ref.watch(chatScopeProvider.select((s) => s?.userId));
    final people = ref.watch(typingProvider.select((all) => all[channelId])) ?? const <String, String>{};
    final names = [for (final e in people.entries) if (e.key != me) e.value];
    final text = switch (names.length) {
      0 => '',
      1 || 2 => '${names.join('、')} 正在輸入…',
      _ => '好幾個人正在輸入…',
    };
    return SizedBox(
      height: 22,
      child: Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: OideaType.caption.copyWith(color: context.mutedText),
      ),
    );
  }
}

/// 準備送出的附件：各自的進度與失敗原因，可以單獨重試或移除。
class _AttachmentStrip extends StatelessWidget {
  const _AttachmentStrip(this.attachments, {required this.controller});

  final List<Attachment> attachments;
  final ComposerController controller;

  @override
  Widget build(BuildContext context) => ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 190),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(OideaSpace.space2, OideaSpace.space2, OideaSpace.space2, 0),
          child: Wrap(
            spacing: OideaSpace.space2,
            runSpacing: OideaSpace.space2,
            children: [
              for (final a in attachments)
                _AttachmentCard(
                  a,
                  key: ValueKey(a.id),
                  onRetry: () => controller.retry(a.id),
                  onRemove: () => controller.remove(a.id),
                ),
            ],
          ),
        ),
      );
}

class _AttachmentCard extends StatelessWidget {
  const _AttachmentCard(this.attachment, {super.key, required this.onRetry, required this.onRemove});

  final Attachment attachment;
  final VoidCallback onRetry;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final a = attachment;
    final failed = a.status == AttachmentStatus.failed;
    final status = switch (a.status) {
      AttachmentStatus.waiting => '等待上傳',
      AttachmentStatus.uploading => '上傳中 ${(a.progress * 100).round()}%',
      AttachmentStatus.done => formatFileSize(a.bytes?.length ?? 0),
      AttachmentStatus.failed => a.error ?? '上傳失敗',
    };
    final bytes = a.bytes;
    return Container(
      width: 230,
      height: 52,
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        borderRadius: OideaRadius.mdAll,
        color: context.softFill,
        border: Border.all(color: failed ? context.dangerText : context.hairline),
      ),
      child: Stack(
        children: [
          Row(
            children: [
              SizedBox(
                width: 48,
                height: 52,
                child: bytes != null && isPreviewableImage(a.mimeType)
                    ? Image.memory(
                        bytes,
                        fit: BoxFit.cover,
                        cacheWidth: 144,
                        excludeFromSemantics: true,
                        gaplessPlayback: true,
                        errorBuilder: (_, __, ___) => Icon(fileIcon(a.mimeType), color: fileColor(a.mimeType)),
                      )
                    : Icon(fileIcon(a.mimeType), color: fileColor(a.mimeType)),
              ),
              const SizedBox(width: OideaSpace.space2),
              Expanded(
                child: Tooltip(
                  message: failed ? '${a.name}：$status' : a.name,
                  excludeFromSemantics: true,
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(a.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: OideaType.caption),
                      Text(
                        status,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: OideaType.caption.copyWith(color: failed ? context.dangerText : context.mutedText),
                      ),
                    ],
                  ),
                ),
              ),
              if (a.canRetry)
                ChatIconButton(icon: Icons.refresh, label: '重試上傳 ${a.name}', size: 28, onPressed: onRetry),
              ChatIconButton(icon: Icons.close, label: '移除 ${a.name}', size: 28, onPressed: onRemove),
              const SizedBox(width: OideaSpace.space05),
            ],
          ),
          if (a.isBusy)
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: ExcludeSemantics(
                child: LinearProgressIndicator(
                  minHeight: 3,
                  value: a.status == AttachmentStatus.uploading ? a.progress : 0,
                ),
              ),
            ),
        ],
      ),
    );
  }
}

typedef _Whiteboard = ({String id, String title});

/// 取個名字，建好白板就貼到對話裡。
class _NewWhiteboardDialog extends ConsumerStatefulWidget {
  const _NewWhiteboardDialog({required this.target});

  /// 要貼到哪裡。
  final String target;

  @override
  ConsumerState<_NewWhiteboardDialog> createState() => _NewWhiteboardDialogState();
}

class _NewWhiteboardDialogState extends ConsumerState<_NewWhiteboardDialog> {
  final _title = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<void> _create() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final typed = _title.text.trim();
    final title = typed.isEmpty ? '未命名的白板' : typed;
    try {
      final id = await ref
          .read(chatApiProvider)
          .createWhiteboard(workspaceId: ref.read(chatScopeProvider)?.workspaceId ?? '', title: title);
      if (mounted) Navigator.pop<_Whiteboard>(context, (id: id, title: title));
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = apiErrorMessage(e, fallback: '白板建立失敗，請再試一次');
      });
    }
  }

  @override
  Widget build(BuildContext context) => ChatDialog(
        title: '新增白板',
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
          FilledButton(onPressed: _busy ? null : _create, child: const Text('新增並貼上')),
        ],
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space5, vertical: OideaSpace.space1),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextField(
                controller: _title,
                autofocus: true,
                maxLength: 100,
                decoration: const InputDecoration(labelText: '白板名稱', hintText: '例如：官網改版草圖'),
                onSubmitted: (_) => _create(),
              ),
              Text('建立後會貼到${widget.target}，大家點了就能一起畫。', style: OideaType.bodySm.copyWith(color: context.mutedText)),
              if (_error != null) ...[const SizedBox(height: OideaSpace.space2), InlineError(_error!)],
            ],
          ),
        ),
      );
}
