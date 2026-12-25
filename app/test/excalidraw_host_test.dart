import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/whiteboard/canvas_bridge.dart';
import 'package:oidea/features/whiteboard/presentation/pages/excalidraw_host_desktop.dart';
import 'package:oidea/features/whiteboard/presentation/pages/whiteboard_excalidraw_page.dart';
import 'package:oidea/features/whiteboard/presentation/widgets/canvas_frame_webview.dart';

void main() {
  // 這些測試都是沒有 CANVAS_URL／WEB_BASE_URL 的建置

  testWidgets('桌面平台、沒有設定網址：只有說明，沒有按鈕可以把人送到預設的主機', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    await tester.pumpWidget(const MaterialApp(
      home: WhiteboardExcalidrawPage(boardId: 'b-1', pageId: 'p-1'),
    ));
    expect(find.textContaining('尚未設定網頁版網址'), findsOneWidget);
    expect(find.textContaining('WEB_BASE_URL'), findsOneWidget);
    expect(find.text('在瀏覽器開啟'), findsNothing);
    debugDefaultTargetPlatformOverride = null;
  });

  testWidgets('桌面平台、有設定網址：在瀏覽器開啟網頁版的同一頁', (tester) async {
    final opened = <Uri>[];
    await tester.pumpWidget(MaterialApp(
      home: ExcalidrawDesktopHost(
        boardId: 'b-1',
        pageId: 'p-1',
        webAppUrl: Uri.parse('https://app.example.test/'),
        open: (url) async {
          opened.add(url);
          return true;
        },
      ),
    ));
    await tester.tap(find.text('在瀏覽器開啟'));
    await tester.pump();

    expect(opened.map((u) => u.toString()), ['https://app.example.test/#/whiteboard/excalidraw/b-1/p-1']);
    expect(find.byType(SnackBar), findsNothing);
  });

  testWidgets('桌面平台：瀏覽器開不起來要說', (tester) async {
    for (final open in <OpenInBrowser>[(_) async => false, (_) async => throw StateError('no browser')]) {
      await tester.pumpWidget(MaterialApp(
        key: UniqueKey(),
        home: ExcalidrawDesktopHost(
          boardId: 'b-1',
          pageId: 'p-1',
          webAppUrl: Uri.parse('https://app.example.test/'),
          open: open,
        ),
      ));
      await tester.tap(find.text('在瀏覽器開啟'));
      await tester.pump();
      expect(find.text('無法開啟瀏覽器，請稍後再試。'), findsOneWidget);
    }
  });

  testWidgets('手機、沒有設定畫布網址：不開內嵌瀏覽器、不送任何訊息，顯示說明', (tester) async {
    final bridge = CanvasBridge(init: () => {}, token: () async => 'token-1');
    addTearDown(bridge.dispose);

    // 沒有登記內嵌瀏覽器的平台實作：只要去建 WebViewController 就會丟例外
    await tester.pumpWidget(ProviderScope(
      child: MaterialApp(home: Scaffold(body: CanvasFrame(bridge: bridge))),
    ));
    await tester.pump();

    expect(tester.takeException(), isNull);
    expect(find.textContaining('尚未設定白板網址'), findsOneWidget);
    expect(find.text('重試'), findsNothing);
    expect(bridge.failed.value, isTrue, reason: '外層的「正在開啟白板…」要收掉');
    // 橋沒有接到任何地方：token 不會被送出去
    expect(bridge.send, isNull);
  });
}
