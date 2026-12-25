import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../../shared/widgets/common_widgets.dart';
import '../../providers/whiteboard_provider.dart';
import 'whiteboard_excalidraw_page.dart';
import 'whiteboard_pencil_page.dart';

/// `/whiteboard/canvas/<白板 id>`：直接進到第一頁。白板列表與聊天裡的白板卡片都開這個網址。
///
/// 直接在這個網址顯示那一頁、不轉址，瀏覽器的上一頁才不會卡在這裡。
class WhiteboardOpenPage extends ConsumerWidget {
  const WhiteboardOpenPage({super.key, required this.boardId});

  final String boardId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return ref.watch(entryPageProvider(boardId)).when(
          loading: () => Scaffold(appBar: AppBar(title: const Text('白板')), body: const LoadingWidget()),
          error: (error, _) => Scaffold(
            appBar: AppBar(title: const Text('白板')),
            body: AppErrorWidget(
              message: whiteboardErrorMessage(error),
              onRetry: () => ref.invalidate(entryPageProvider(boardId)),
            ),
          ),
          data: (page) => WhiteboardPageView(
            boardId: boardId,
            pageId: page['id'] as String,
            format: page['format'] as String,
          ),
        );
  }
}

/// 一頁白板：能手寫的裝置打開手寫頁時用手寫畫面，其他都進畫布
/// （手寫頁在畫布裡只看得到縮圖，但可以換頁、加頁）。
class WhiteboardPageView extends StatelessWidget {
  const WhiteboardPageView({super.key, required this.boardId, required this.pageId, required this.format});

  final String boardId;
  final String pageId;
  final String format;

  @override
  Widget build(BuildContext context) => format == 'pencilkit' && canEditHandwriting
      ? WhiteboardPencilPage(key: ValueKey((boardId, pageId)), boardId: boardId, pageId: pageId)
      : WhiteboardExcalidrawPage(boardId: boardId, pageId: pageId);
}
