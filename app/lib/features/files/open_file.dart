import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/platform/open_url.dart';
import '../chat/models/chat_models.dart';
import 'file_links.dart';
import 'presentation/pages/image_viewer_page.dart';

/// 打開檔案：圖片在畫面上看，其他的開新分頁；[download] 是一律下載。
///
/// 聊天附件、檔案庫、任務附件、搜尋結果都走這裡。打不開就丟例外，呼叫的地方用 `tryAction` 說明。
Future<void> openFile(BuildContext context, ChatFile file, {bool download = false}) async {
  final url = download ? fileDownloadUrl(file.url) : fileOpenUrl(file.url);
  if (url == null) throw StateError('no url for file ${file.id}');
  if (!download && isPreviewableImage(file.fileType)) {
    await ImageViewerPage.open(context, url: url, title: file.fileName, downloadUrl: fileDownloadUrl(file.url));
  } else {
    await ProviderScope.containerOf(context, listen: false).read(openUrlProvider)(url);
  }
}
