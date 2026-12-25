import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../core/platform/open_url.dart';
import '../../../../core/theme/app_theme.dart';

/// 全螢幕看圖：滾輪或捏合縮放、拖曳移動，按 Esc 關閉。
class ImageViewerPage extends ConsumerWidget {
  const ImageViewerPage({super.key, required this.url, required this.title, this.downloadUrl});

  /// 完整網址（經過 `fileOpenUrl`）。
  final String url;
  final String title;

  /// 完整的下載網址；沒有就不顯示下載鈕。
  final String? downloadUrl;

  /// 蓋住整個 App（包含側欄）打開。
  static Future<void> open(
    BuildContext context, {
    required String url,
    required String title,
    String? downloadUrl,
  }) =>
      Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<void>(
        fullscreenDialog: true,
        builder: (_) => ImageViewerPage(url: url, title: title, downloadUrl: downloadUrl),
      ));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final download = downloadUrl;
    return CallbackShortcuts(
      bindings: {const SingleActivator(LogicalKeyboardKey.escape): () => Navigator.maybePop(context)},
      child: Focus(
        autofocus: true,
        child: Scaffold(
          backgroundColor: Colors.black,
          appBar: AppBar(
            backgroundColor: Colors.black,
            foregroundColor: Colors.white,
            iconTheme: const IconThemeData(color: Colors.white),
            leading: IconButton(
              icon: const Icon(Icons.close),
              tooltip: '關閉',
              onPressed: () => Navigator.maybePop(context),
            ),
            title: Text(
              title,
              style: const TextStyle(fontSize: OideaFontSize.size14, color: Colors.white),
            ),
            actions: [
              if (download != null)
                IconButton(
                  icon: const Icon(Icons.download_outlined),
                  tooltip: '下載',
                  onPressed: () => ref.read(openUrlProvider)(download),
                ),
              const SizedBox(width: OideaSpace.space2),
            ],
          ),
          body: Center(
            child: InteractiveViewer(
              minScale: 0.5,
              maxScale: 6,
              child: Image.network(
                url,
                fit: BoxFit.contain,
                semanticLabel: title,
                errorBuilder: (_, __, ___) => const Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.broken_image_outlined, color: Colors.white70, size: OideaSize.controlHeight),
                    SizedBox(height: OideaSpace.space2),
                    Text('圖片載入失敗', style: TextStyle(color: Colors.white70)),
                  ],
                ),
                loadingBuilder: (_, child, progress) =>
                    progress == null ? child : const CircularProgressIndicator(color: Colors.white),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
