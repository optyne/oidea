import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../../core/theme/app_theme.dart';
import '../../canvas_bridge.dart';

/// Windows、macOS 版沒有內嵌的畫布，用瀏覽器打開網頁版的同一頁。
class ExcalidrawDesktopHost extends StatelessWidget {
  const ExcalidrawDesktopHost({super.key, required this.boardId, required this.pageId});
  final String boardId;
  final String pageId;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('白板')),
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('桌面版請在瀏覽器裡編輯白板。'),
            const SizedBox(height: OideaSpace.space3),
            FilledButton.icon(
              icon: const Icon(Icons.open_in_browser),
              label: const Text('在瀏覽器開啟'),
              onPressed: () => launchUrl(Uri.parse(
                  '${kCanvasUrl.replaceAll('/canvas/', '')}/#/whiteboard/excalidraw/$boardId/$pageId')),
            ),
          ],
        ),
      ),
    );
  }
}
