import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/theme/app_theme.dart';
import '../../../files/file_links.dart';
import '../../../files/open_file.dart';
import '../../models/chat_models.dart';
import '../../state/message_actions.dart';
import '../chat_ui.dart';

/// 訊息的附件：圖片直接預覽，其他檔案一張卡片，都可以開啟與下載。
class MessageAttachments extends ConsumerWidget {
  const MessageAttachments({super.key, required this.message});

  final ChatMessage message;

  /// 網址有時效；過期了就先換一份新的再用。
  Future<ChatFile> _fresh(WidgetRef ref, ChatFile file) async {
    if (!isFileUrlExpired(file.url)) return file;
    final message = await ref.read(messageActionsProvider).reload(this.message);
    return message.files.where((f) => f.id == file.id).firstOrNull ?? file;
  }

  Future<void> _open(BuildContext context, WidgetRef ref, ChatFile file, {bool download = false}) =>
      tryAction(context, fallback: '檔案打不開，請稍後再試', () async {
        final fresh = await _fresh(ref, file);
        if (context.mounted) await openFile(context, fresh, download: download);
      });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final single = message.files.length == 1;
    return Padding(
      padding: const EdgeInsets.only(top: OideaSpace.space1),
      child: Wrap(
        spacing: OideaSpace.space2,
        runSpacing: OideaSpace.space2,
        children: [
          for (final file in message.files)
            if (isPreviewableImage(file.fileType) && file.url != null)
              _ImageThumb(
                key: ValueKey(file.id),
                file: file,
                size: single ? const Size(320, 200) : const Size(156, 117),
                onOpen: () => _open(context, ref, file),
                onReload: () => ref.read(messageActionsProvider).reload(message),
              )
            else
              _FileCard(
                key: ValueKey(file.id),
                file: file,
                onOpen: () => _open(context, ref, file),
                onDownload: () => _open(context, ref, file, download: true),
              ),
        ],
      ),
    );
  }
}

/// 固定大小的縮圖：圖片載入前後不會把訊息推來推去。
class _ImageThumb extends StatefulWidget {
  const _ImageThumb({super.key, required this.file, required this.size, required this.onOpen, required this.onReload});

  final ChatFile file;
  final Size size;
  final VoidCallback onOpen;
  final Future<void> Function() onReload;

  @override
  State<_ImageThumb> createState() => _ImageThumbState();
}

class _ImageThumbState extends State<_ImageThumb> {
  int _attempt = 0;

  /// 看得到圖之後就不再換回載入中。重抓訊息時網址可能換一份，這樣才不會閃。
  bool _shown = false;

  Future<void> _retry() async {
    await tryAction(context, widget.onReload, fallback: '圖片載入失敗，請稍後再試');
    if (mounted) setState(() => _attempt++);
  }

  @override
  Widget build(BuildContext context) {
    return ClipRRect(
      borderRadius: OideaRadius.mdAll,
      child: Container(
        width: widget.size.width,
        height: widget.size.height,
        color: context.softFill,
        child: Image.network(
          fileOpenUrl(widget.file.url)!,
          key: ValueKey(_attempt),
          fit: BoxFit.cover,
          excludeFromSemantics: true,
          gaplessPlayback: true,
          frameBuilder: (_, child, frame, __) {
            if (frame != null) _shown = true;
            if (_shown) return _tappable(child);
            return const Center(
              child: SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2)),
            );
          },
          errorBuilder: (_, __, ___) => Semantics(
            button: true,
            child: InkWell(
              onTap: _retry,
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(Icons.broken_image_outlined, color: context.mutedText),
                  Text('圖片載入失敗，點一下重試', style: OideaType.caption.copyWith(color: context.mutedText)),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _tappable(Widget image) => Semantics(
        button: true,
        label: '圖片：${widget.file.fileName}',
        child: Stack(
          fit: StackFit.expand,
          children: [
            image,
            Material(type: MaterialType.transparency, child: InkWell(onTap: widget.onOpen)),
          ],
        ),
      );
}

class _FileCard extends StatelessWidget {
  const _FileCard({super.key, required this.file, required this.onOpen, required this.onDownload});

  final ChatFile file;
  final VoidCallback onOpen;
  final VoidCallback onDownload;

  @override
  Widget build(BuildContext context) {
    final available = file.url != null;
    return CardFrame(
      child: Row(
        children: [
          Expanded(
            child: Semantics(
              button: available,
              label: '檔案：${file.fileName}，${formatFileSize(file.fileSize)}',
              excludeSemantics: true,
              onTap: available ? onOpen : null,
              child: InkWell(
                onTap: available ? onOpen : null,
                child: Padding(
                  padding: const EdgeInsets.all(OideaSpace.space25),
                  child: Row(
                    children: [
                      Icon(fileIcon(file.fileType), color: fileColor(file.fileType), size: 26),
                      const SizedBox(width: OideaSpace.space25),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(file.fileName, maxLines: 1, overflow: TextOverflow.ellipsis, style: OideaType.label),
                            Text(formatFileSize(file.fileSize),
                                style: OideaType.caption.copyWith(color: context.mutedText)),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
          if (available)
            Padding(
              padding: const EdgeInsets.only(right: OideaSpace.space2),
              child: ChatIconButton(
                icon: Icons.download_outlined,
                label: '下載 ${file.fileName}',
                onPressed: onDownload,
              ),
            ),
        ],
      ),
    );
  }
}

/// 訊息裡的卡片外框（檔案、白板）。
class CardFrame extends StatelessWidget {
  const CardFrame({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) => ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 320),
        child: Material(
          color: Theme.of(context).colorScheme.surface,
          clipBehavior: Clip.antiAlias,
          shape: RoundedRectangleBorder(
            borderRadius: OideaRadius.mdAll,
            side: BorderSide(color: context.hairline),
          ),
          child: child,
        ),
      );
}

/// 貼到頻道的白板。
class WhiteboardCard extends StatelessWidget {
  const WhiteboardCard({super.key, required this.whiteboardId, required this.title, this.deleted = false});

  final String whiteboardId;
  final String title;

  /// 白板已經被刪掉：卡片留著，但不能再開。
  final bool deleted;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: OideaSpace.space1),
        child: CardFrame(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space3, vertical: OideaSpace.space25),
            child: Row(
              children: [
                Icon(Icons.draw_outlined, color: deleted ? context.mutedText : OideaTokens.accent, size: 26),
                const SizedBox(width: OideaSpace.space25),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: OideaType.label),
                      Text(deleted ? '白板已刪除' : '白板', style: OideaType.caption.copyWith(color: context.mutedText)),
                    ],
                  ),
                ),
                const SizedBox(width: OideaSpace.space2),
                TextButton(
                  onPressed: deleted ? null : () => context.go('/whiteboard/canvas/$whiteboardId'),
                  child: const Text('開啟白板'),
                ),
              ],
            ),
          ),
        ),
      );
}
