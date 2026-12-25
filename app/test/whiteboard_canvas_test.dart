import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/auth_session.dart';
import 'package:pencil_canvas/pencil_canvas.dart';

import 'support/sso_fakes.dart';
import 'support/whiteboard_fakes.dart';

String jwt(DateTime expires) {
  String part(Object value) => base64Url.encode(utf8.encode(jsonEncode(value))).replaceAll('=', '');
  return '${part({'alg': 'none'})}.${part({'exp': expires.millisecondsSinceEpoch ~/ 1000})}.x';
}

FakeBoardApi twoBoards() => FakeBoardApi(
      boards: [boardJson('b-1', title: '產品流程'), boardJson('b-2', title: '週會')],
      pages: {
        'b-1': [pageJson('p-1'), pageJson('p-2')],
        'b-2': [pageJson('p-9')],
      },
    );

void main() {
  group('打開白板', () {
    testWidgets('白板網址直接進第一頁的畫布，把需要的資料交給畫布', (tester) async {
      final app = BoardApp(api: twoBoards(), at: '/whiteboard/canvas/b-1');
      await app.pump(tester);

      expect(find.text('產品流程'), findsOneWidget);
      expect(find.text('畫布在這裡'), findsOneWidget);
      expect(find.text('正在開啟白板…'), findsNothing);
      expect(app.canvas.received, [
        {
          'type': 'init',
          'token': 'token-1',
          'boardId': 'b-1',
          'pageId': 'p-1',
          'apiBase': 'https://api.test/api',
          'user': {'id': 'u-1', 'displayName': '王小美'},
          'theme': 'light',
        },
      ]);
    });

    testWidgets('第一頁是 iPad 手寫、這台不能寫 → 進第一個能畫的頁；都是手寫就讓畫布顯示縮圖', (tester) async {
      final api = twoBoards();
      api.pages['b-1'] = [pageJson('p-ink', format: 'pencilkit'), pageJson('p-2')];
      api.pages['b-2'] = [pageJson('p-ink', format: 'pencilkit')];
      final app = BoardApp(api: api, at: '/whiteboard/canvas/b-1');
      await app.pump(tester);
      expect(app.canvas.last('init')['pageId'], 'p-2');

      app.router.go('/whiteboard/canvas/b-2');
      await tester.pumpAndSettle();
      expect(app.canvas.last('init'), containsPair('pageId', 'p-ink'));
    });

    testWidgets('白板不存在 → 說明原因，不會卡在載入中', (tester) async {
      final app = BoardApp(api: twoBoards(), at: '/whiteboard/canvas/gone');
      await app.pump(tester);
      expect(find.textContaining('已經被刪除'), findsOneWidget);
      expect(app.canvas.received, isEmpty);
    });

    testWidgets('畫布載入失敗 → 看得到失敗的說明，不會一直蓋著「正在開啟」', (tester) async {
      final app = BoardApp(api: twoBoards(), at: '/whiteboard/canvas/b-1');
      app.canvas.loads = false;
      await app.pump(tester, settle: false);
      expect(find.text('正在開啟白板…'), findsOneWidget);
      app.canvas.fail();
      await tester.pumpAndSettle();
      expect(find.text('正在開啟白板…'), findsNothing);
    });

    testWidgets('開著超過 token 的有效時間：畫布來要時先換新的再給', (tester) async {
      final now = DateTime.now();
      final fresh = jwt(now.add(const Duration(minutes: 15)));
      final tokens = MemoryTokenStore(accessToken: jwt(now.add(const Duration(minutes: 5))), refreshToken: 'refresh-1');
      final adapter = FakeAdapter((_) async => jsonBody({'accessToken': fresh, 'refreshToken': 'refresh-2'}, 201));
      final app = BoardApp(
        api: twoBoards(),
        at: '/whiteboard/canvas/b-1',
        tokens: tokens,
        authDio: Dio(BaseOptions(baseUrl: 'https://api.test/api/'))..httpClientAdapter = adapter,
      );
      await app.pump(tester);
      expect(adapter.requests, isEmpty);

      tokens.accessToken = jwt(now.subtract(const Duration(seconds: 1)));
      await tester.runAsync(() => app.canvas.say({'type': 'tokenRequest', 'requestId': 'r-1'}));
      expect(app.canvas.last('token'), {'type': 'token', 'requestId': 'r-1', 'token': fresh});
      expect(adapter.requests.single.path, 'auth/refresh');
    });

    testWidgets('App 換深淺色 → 畫布跟著換', (tester) async {
      final app = BoardApp(api: twoBoards(), at: '/whiteboard/canvas/b-1');
      await app.pump(tester);
      app.themeMode.value = ThemeMode.dark;
      await tester.pumpAndSettle();
      expect(app.canvas.received.last, {'type': 'theme', 'theme': 'dark'});
    });

    testWidgets('畫布重新載入 → 回到使用者後來換到的那一頁', (tester) async {
      final app = BoardApp(api: twoBoards(), at: '/whiteboard/canvas/b-1');
      await app.pump(tester);
      await app.canvas.say({'type': 'pageChanged', 'pageId': 'p-2', 'format': 'excalidraw'});
      await app.canvas.say({'type': 'ready'});
      expect(app.canvas.last('init')['pageId'], 'p-2');
    });
  });

  group('離開畫布', () {
    testWidgets('返回：先請畫布存好，再回列表，列表重新整理', (tester) async {
      final api = twoBoards();
      final app = BoardApp(api: api);
      await app.pump(tester);
      await tester.tap(find.text('產品流程'));
      await tester.pumpAndSettle();
      final before = api.listed;

      app.canvas.saved = null; // 還在存
      await tester.tap(find.byType(BackButton));
      await tester.pump();
      expect(app.canvas.types.last, 'flush');
      expect(find.byTooltip('正在儲存'), findsOneWidget);
      expect(find.text('畫布在這裡'), findsOneWidget);

      await app.canvas.say({'type': 'flushed', 'saved': true});
      await tester.pumpAndSettle();
      expect(app.location, '/whiteboard');
      expect(find.text('週會'), findsOneWidget);
      expect(api.listed, before + 1);
    });

    testWidgets('點側欄離開、沒存到：先問；留下來就還在畫布，也可以先離開', (tester) async {
      final app = BoardApp(api: twoBoards(), at: '/whiteboard/canvas/b-1');
      await app.pump(tester);
      app.canvas.saved = false;

      await tester.tap(find.text('聊天'));
      await tester.pumpAndSettle();
      expect(find.textContaining('還有內容沒存到伺服器'), findsOneWidget);
      await tester.tap(find.text('留在白板'));
      await tester.pumpAndSettle();
      expect(app.location, '/whiteboard/canvas/b-1');
      expect(find.text('畫布在這裡'), findsOneWidget);
      expect(find.byTooltip('正在儲存'), findsNothing);

      await tester.tap(find.text('聊天'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('先離開'));
      await tester.pumpAndSettle();
      expect(find.text('聊天的內容'), findsOneWidget);
    });

    testWidgets('系統的返回鍵也一樣', (tester) async {
      final app = BoardApp(api: twoBoards(), at: '/whiteboard/canvas/b-1');
      await app.pump(tester);
      app.canvas.saved = false;
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.textContaining('還有內容沒存到伺服器'), findsOneWidget);
    });

    // 第二組網址中間沒有載入畫面：新的畫面先出現，舊的才關掉
    for (final (from, to) in [
      ('/whiteboard/canvas/b-1', '/whiteboard/canvas/b-2'),
      ('/whiteboard/excalidraw/b-1/p-1', '/whiteboard/excalidraw/b-2/p-9'),
    ]) {
      testWidgets('直接從 $from 換到 $to：先存好前一個，再打開新的；之後離開問的是新的', (tester) async {
        final app = BoardApp(api: twoBoards(), at: from);
        await app.pump(tester);
        app.router.go(to);
        await tester.pumpAndSettle();
        expect(app.canvas.types, ['init', 'flush', 'init']);
        expect(app.canvas.last('init'), allOf(containsPair('boardId', 'b-2'), containsPair('pageId', 'p-9')));
        expect(find.text('週會'), findsOneWidget);

        await tester.tap(find.text('聊天'));
        await tester.pumpAndSettle();
        expect(app.canvas.types.last, 'flush');
        expect(find.text('聊天的內容'), findsOneWidget);
      });
    }
  });

  group('iPad 的手寫頁', () {
    Future<BoardApp> openInkPage(WidgetTester tester) async {
      fakePencilCanvas(tester);
      final api = twoBoards();
      api.pages['b-1'] = [pageJson('p-ink', format: 'pencilkit'), pageJson('p-2')];
      final app = BoardApp(api: api, at: '/whiteboard/canvas/b-1');
      await app.pump(tester);
      return app;
    }

    void draw(WidgetTester tester) =>
        tester.widget<PencilCanvasView>(find.byType(PencilCanvasView)).onDrawingChanged!();

    testWidgets('能手寫的裝置：第一頁是手寫頁就直接開始寫；在畫布裡換到手寫頁也會進來', (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      final app = await openInkPage(tester);
      expect(find.byType(PencilCanvasView), findsOneWidget);
      expect(app.canvas.received, isEmpty);

      app.router.go('/whiteboard/excalidraw/b-1/p-2');
      await tester.pumpAndSettle();
      expect(find.text('畫布在這裡'), findsOneWidget);
      await app.canvas.say({'type': 'pageChanged', 'pageId': 'p-ink', 'format': 'pencilkit'});
      await tester.pumpAndSettle();
      expect(app.location, '/whiteboard/pencil/b-1/p-ink');
      expect(find.byType(PencilCanvasView), findsOneWidget);
      debugDefaultTargetPlatformOverride = null;
    });

    testWidgets('剛寫完就點側欄離開：先存好才走', (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      final app = await openInkPage(tester);
      draw(tester);
      await tester.tap(find.text('聊天'));
      await tester.pumpAndSettle();
      expect(app.api.calls, ['save:b-1:p-ink:AQID']);
      expect(find.text('聊天的內容'), findsOneWidget);
      debugDefaultTargetPlatformOverride = null;
    });

    testWidgets('斷網時離開：先問，不會悄悄丟掉；留下來的話，連上後自動補存', (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      final app = await openInkPage(tester);
      final saves = app.api.calls;
      app.api.failing = true;
      draw(tester);

      await tester.tap(find.text('聊天'));
      await tester.pumpAndSettle();
      expect(find.text('存檔失敗'), findsOneWidget);
      expect(saves, hasLength(1)); // 不會一直重打
      await tester.tap(find.text('重試'));
      await tester.pumpAndSettle();
      expect(find.text('存檔失敗'), findsOneWidget);
      expect(saves, hasLength(2));

      await tester.tap(find.text('留在頁面'));
      await tester.pumpAndSettle();
      expect(find.byType(PencilCanvasView), findsOneWidget);
      expect(find.text('未同步'), findsOneWidget);
      // 停筆 2 秒的那次自動存檔也失敗；之後沒有再寫，要靠失敗後的重試補上
      await tester.pump(const Duration(seconds: 3));
      expect(saves, hasLength(3));
      app.api.failing = false;
      await tester.pump(const Duration(seconds: 60));
      await tester.pumpAndSettle();
      expect(find.text('未同步'), findsNothing);
      expect(saves, hasLength(4));

      app.api.failing = true;
      draw(tester);
      await tester.tap(find.byType(BackButton));
      await tester.pumpAndSettle();
      await tester.tap(find.text('放棄這些筆跡並離開'));
      await tester.pumpAndSettle();
      expect(app.location, '/whiteboard');
      debugDefaultTargetPlatformOverride = null;
    });
  });
}
