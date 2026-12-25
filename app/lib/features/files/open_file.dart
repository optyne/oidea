import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/network/api_client.dart';
import '../../core/platform/open_url.dart';
import '../chat/models/chat_models.dart';
import 'file_links.dart';
import 'presentation/pages/image_viewer_page.dart';

/// 打開檔案：圖片在畫面上看，其他的開新分頁；[download] 是一律下載。
///
/// 聊天附件、檔案庫、任務附件、搜尋結果都走這裡。打不開就丟例外，呼叫的地方用 `tryAction` 說明。
///
/// 簽章網址有時效：畫面開了很久、網址過期了，就先跟後端換一份新的再開。
Future<void> openFile(BuildContext context, ChatFile file, {bool download = false}) async {
  final container = ProviderScope.containerOf(context, listen: false);
  if (isFileUrlExpired(file.url)) {
    file = ChatFile.fromJson(await container.read(apiClientProvider).getFile(file.id));
    if (!context.mounted) return;
  }
  final url = download ? fileDownloadUrl(file.url) : fileOpenUrl(file.url);
  if (url == null) throw StateError('no url for file ${file.id}');
  if (!download && isPreviewableImage(file.fileType)) {
    await ImageViewerPage.open(context, url: url, title: file.fileName, downloadUrl: fileDownloadUrl(file.url));
  } else {
    await container.read(openUrlProvider)(url);
  }
}
