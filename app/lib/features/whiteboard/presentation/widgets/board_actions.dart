import 'package:flutter/material.dart';

import '../../../../core/network/api_url.dart';
import '../../../files/file_links.dart' show isFileUrlExpired;

/// 問白板的名稱；取消是 null。留空時用 [ifEmpty]，沒有給 [ifEmpty] 就不讓送出。
Future<String?> askBoardTitle(
  BuildContext context, {
  required String heading,
  required String action,
  String initial = '',
  String? ifEmpty,
}) {
  return showDialog<String>(
    context: context,
    builder: (_) => _TitleDialog(heading: heading, action: action, initial: initial, ifEmpty: ifEmpty),
  );
}

class _TitleDialog extends StatefulWidget {
  const _TitleDialog({required this.heading, required this.action, required this.initial, this.ifEmpty});

  final String heading;
  final String action;
  final String initial;
  final String? ifEmpty;

  @override
  State<_TitleDialog> createState() => _TitleDialogState();
}

class _TitleDialogState extends State<_TitleDialog> {
  late final _controller = TextEditingController(text: widget.initial)
    ..selection = TextSelection(baseOffset: 0, extentOffset: widget.initial.length);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    final typed = _controller.text.trim();
    final title = typed.isEmpty ? widget.ifEmpty : typed;
    if (title != null) Navigator.pop(context, title);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.heading),
      content: TextField(
        controller: _controller,
        autofocus: true,
        maxLength: 200,
        decoration: InputDecoration(labelText: '白板名稱', hintText: widget.ifEmpty, counterText: ''),
        onSubmitted: (_) => _submit(),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
        FilledButton(onPressed: _submit, child: Text(widget.action)),
      ],
    );
  }
}

/// 刪除前的確認；確定要刪才回 true。
Future<bool> confirmDelete(BuildContext context, {required String title, required String message}) async {
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('取消')),
        FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: Theme.of(context).colorScheme.error,
            foregroundColor: Theme.of(context).colorScheme.onError,
          ),
          onPressed: () => Navigator.pop(context, true),
          child: const Text('刪除'),
        ),
      ],
    ),
  );
  return confirmed ?? false;
}

/// 白板或頁面的縮圖。縮圖一律畫在白底上，深色主題也是。
class BoardThumbnail extends StatelessWidget {
  const BoardThumbnail({super.key, required this.url, this.onExpired});

  /// 後端給的相對網址（有期限的簽章網址）；還沒有縮圖是 null。
  final String? url;

  /// 縮圖載不出來而且網址過期了：請外面重抓清單換新的網址。同一個網址只叫一次。
  final VoidCallback? onExpired;

  static final Set<String> _refetchedFor = {};

  @override
  Widget build(BuildContext context) {
    final placeholder = Center(
      child: Icon(Icons.draw_outlined, size: 40, color: Theme.of(context).colorScheme.outlineVariant),
    );
    final resolved = resolveApiUrl(url);
    if (resolved == null) return placeholder;
    return ColoredBox(
      color: Colors.white,
      child: Image.network(
        resolved,
        fit: BoxFit.contain,
        // 更新縮圖時網址會變，新的載好之前先留著舊的，不要閃
        gaplessPlayback: true,
        errorBuilder: (context, _, __) {
          final refetch = onExpired;
          if (refetch != null && isFileUrlExpired(url) && _refetchedFor.add(url!)) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (context.mounted) refetch();
            });
          }
          return placeholder;
        },
      ),
    );
  }
}
