import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'presentation/pages/whiteboard_home_page.dart';
import 'presentation/pages/whiteboard_open_page.dart';
import 'presentation/pages/whiteboard_pages_page.dart';
import 'providers/whiteboard_provider.dart';

/// `/whiteboard` 底下的所有網址。
GoRoute whiteboardRoute(Ref ref) {
  // 返回、點側欄、瀏覽器的上一頁都會經過這裡：先把畫好的存完再離開
  FutureOr<bool> saveBeforeLeaving(BuildContext _, GoRouterState __) => ref.read(openCanvasProvider).leave();

  GoRoute page(String path, String format) => GoRoute(
        path: '$path/:boardId/:pageId',
        onExit: saveBeforeLeaving,
        builder: (context, state) => WhiteboardPageView(
          boardId: state.pathParameters['boardId']!,
          pageId: state.pathParameters['pageId']!,
          format: format,
        ),
      );

  return GoRoute(
    path: '/whiteboard',
    builder: (context, state) => const WhiteboardHomePage(),
    routes: [
      GoRoute(
        path: 'canvas/:boardId',
        onExit: saveBeforeLeaving,
        builder: (context, state) => WhiteboardOpenPage(boardId: state.pathParameters['boardId']!),
      ),
      GoRoute(
        path: 'pages/:boardId',
        builder: (context, state) => WhiteboardPagesPage(boardId: state.pathParameters['boardId']!),
      ),
      page('excalidraw', 'excalidraw'),
      page('pencil', 'pencilkit'),
    ],
  );
}
