import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../../core/theme/app_theme.dart';
import '../../canvas_bridge.dart';

/// 用外面的瀏覽器開一個網址；回傳有沒有開成功。
typedef OpenInBrowser = Future<bool> Function(Uri url);

Future<bool> _openInBrowser(Uri url) => launchUrl(url, mode: LaunchMode.externalApplication);

/// Windows、macOS、Linux 版沒有內嵌的畫布，用瀏覽器打開網頁版的同一頁。
///
/// 網頁版的網址來自建置時的設定（見 [resolveWebAppUrl]）；沒有設定就只顯示說明，不開任何網址。
class ExcalidrawDesktopHost extends StatelessWidget {
  const ExcalidrawDesktopHost({
    super.key,
    required this.boardId,
    required this.pageId,
    this.webAppUrl,
    this.open = _openInBrowser,
  });

  final String boardId;
  final String pageId;

  /// 網頁版的網址。不給就看建置時的設定；測試時直接給。
  final Uri? webAppUrl;
  final OpenInBrowser open;

  Future<void> _open(BuildContext context, Uri url) async {
    final messenger = ScaffoldMessenger.of(context);
    var opened = false;
    try {
      opened = await open(url);
    } catch (_) {
      // 沒有可用的瀏覽器時外掛會丟例外，一樣當作沒開成功
    }
    if (!opened) messenger.showSnackBar(const SnackBar(content: Text('無法開啟瀏覽器，請稍後再試。')));
  }

  @override
  Widget build(BuildContext context) {
    final webApp = webAppUrl ?? resolveWebAppUrl();
    return Scaffold(
      appBar: AppBar(title: const Text('白板')),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(OideaSpace.space6),
          child: webApp == null
              ? const Text(
                  '尚未設定網頁版網址，無法在瀏覽器開啟白板。\n請管理員在建置 App 時設定 WEB_BASE_URL 或 CANVAS_URL。',
                  textAlign: TextAlign.center,
                )
              : Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    const Text('桌面版請在瀏覽器裡編輯白板。'),
                    const SizedBox(height: OideaSpace.space3),
                    FilledButton.icon(
                      icon: const Icon(Icons.open_in_browser),
                      label: const Text('在瀏覽器開啟'),
                      onPressed: () =>
                          _open(context, whiteboardWebUrl(webApp, boardId: boardId, pageId: pageId)),
                    ),
                  ],
                ),
        ),
      ),
    );
  }
}
