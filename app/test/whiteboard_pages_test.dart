import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/api_client.dart';
import 'package:oidea/features/whiteboard/presentation/pages/whiteboard_pages_page.dart';

import 'support/whiteboard_fakes.dart';

class _FakeApi extends Fake implements ApiClient {
  _FakeApi({this.thumbnails = const []});

  /// 每次抓清單時第一頁的縮圖網址；用完了就一直是最後一個，沒有就是沒有縮圖。
  final List<String> thumbnails;
  int listed = 0;

  @override
  Future<List<dynamic>> getWhiteboardPages(String boardId) async {
    final thumbnail = thumbnails.isEmpty ? null : thumbnails[listed.clamp(0, thumbnails.length - 1)];
    listed++;
    return [
      {'id': 'p-1', 'position': 0, 'format': 'excalidraw', 'thumbnailUrl': thumbnail, 'updatedAt': '2026-08-09'},
      {'id': 'p-2', 'position': 1, 'format': 'pencilkit', 'thumbnailUrl': null, 'updatedAt': '2026-08-09'},
    ];
  }

  @override
  Future<Map<String, dynamic>> createWhiteboardPage(String boardId, {String? format}) async =>
      {'id': 'p-new', 'format': format ?? 'pencilkit'};

  @override
  Future<Map<String, dynamic>> getWhiteboard(String id) async =>
      {'id': id, 'title': '測試筆記本', 'data': null};
}

void main() {
  testWidgets('頁面縮圖的簽章網址過期了載不出來：重抓一次頁面清單換新的網址', (tester) async {
    final api = _FakeApi(thumbnails: [
      '/whiteboard/wb-1/pages/p-1/thumbnail?exp=5&sig=old',
      '/whiteboard/wb-1/pages/p-1/thumbnail?exp=4102444800&sig=new',
    ]);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [apiClientProvider.overrideWithValue(api)],
        child: const MaterialApp(home: WhiteboardPagesPage(boardId: 'wb-1')),
      ),
    );
    await tester.pumpAndSettle();
    expect(api.listed, 2);
    expect((tester.widget<Image>(find.byType(Image)).image as NetworkImage).url, endsWith('sig=new'));
    expect(find.text('第 1 頁'), findsOneWidget);
  });

  testWidgets('頁面格：渲染標題與兩張頁卡', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [apiClientProvider.overrideWithValue(_FakeApi())],
        child: const MaterialApp(home: WhiteboardPagesPage(boardId: 'wb-1')),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('測試筆記本'), findsOneWidget);
    expect(find.text('第 1 頁'), findsOneWidget);
    expect(find.text('第 2 頁'), findsOneWidget);
    expect(find.text('新增頁'), findsOneWidget);
    expect(find.byIcon(Icons.devices), findsOneWidget); // 只有 excalidraw 頁有徽章
  });

  testWidgets('空筆記本：顯示引導文案', (tester) async {
    final api = _EmptyApi();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [apiClientProvider.overrideWithValue(api)],
        child: const MaterialApp(home: WhiteboardPagesPage(boardId: 'wb-1')),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.textContaining('還沒有頁面'), findsOneWidget);
  });

  group('管理頁面', () {
    late FakeBoardApi api;
    late BoardApp app;

    Future<void> open(WidgetTester tester) async {
      api = FakeBoardApi(
        boards: [boardJson('b-1', title: '產品流程')],
        pages: {
          'b-1': [pageJson('p-1'), pageJson('p-2'), pageJson('p-3', format: 'pencilkit')],
        },
      );
      app = BoardApp(api: api, at: '/whiteboard/canvas/b-1');
      await app.pump(tester);
      await tester.tap(find.byTooltip('管理頁面'));
      await tester.pumpAndSettle();
      expect(app.location, '/whiteboard/pages/b-1');
    }

    Future<void> menu(WidgetTester tester, int page, String item) async {
      await tester.tap(find.byTooltip('更多').at(page - 1));
      await tester.pumpAndSettle();
      await tester.tap(find.text(item));
      await tester.pumpAndSettle();
    }

    testWidgets('從畫布進來；點一頁就打開那一頁', (tester) async {
      await open(tester);
      await tester.tap(find.text('第 2 頁'));
      await tester.pumpAndSettle();
      expect(app.location, '/whiteboard/excalidraw/b-1/p-2');
      expect(app.canvas.last('init')['pageId'], 'p-2');
    });

    testWidgets('換順序：第一頁不能再往前、最後一頁不能再往後', (tester) async {
      await open(tester);
      await menu(tester, 1, '往前移');
      expect(api.calls, isEmpty);
      await tester.tap(find.text('產品流程'), warnIfMissed: false); // 選單還開著，點旁邊關掉
      await tester.pumpAndSettle();
      expect(find.text('往前移'), findsNothing);

      await menu(tester, 1, '往後移');
      expect(api.calls, ['reorder:b-1:p-2,p-1,p-3']);
      await menu(tester, 3, '往前移');
      expect(api.calls.last, 'reorder:b-1:p-2,p-3,p-1');
    });

    testWidgets('刪除一頁要先確認', (tester) async {
      await open(tester);
      await menu(tester, 2, '刪除此頁');
      await tester.tap(find.text('取消'));
      await tester.pumpAndSettle();
      expect(api.calls, isEmpty);

      await menu(tester, 2, '刪除此頁');
      await tester.tap(find.widgetWithText(FilledButton, '刪除'));
      await tester.pumpAndSettle();
      expect(api.calls, ['deletePage:b-1:p-2']);
      expect(find.text('第 3 頁'), findsNothing);
    });

    testWidgets('新增一頁：直接打開；iPad 可以選手寫頁', (tester) async {
      await open(tester);
      await tester.tap(find.text('新增頁'));
      await tester.pumpAndSettle();
      expect(api.calls, ['addPage:b-1:excalidraw']);
      expect(app.location, '/whiteboard/excalidraw/b-1/p-new');

      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      fakePencilCanvas(tester);
      app.router.go('/whiteboard/pages/b-1');
      await tester.pumpAndSettle();
      await tester.tap(find.text('新增頁'));
      await tester.pumpAndSettle();
      await tester.tap(find.textContaining('手寫頁'));
      await tester.pumpAndSettle();
      expect(api.calls.last, 'addPage:b-1:pencilkit');
      expect(app.location, '/whiteboard/pencil/b-1/p-new');
      debugDefaultTargetPlatformOverride = null;
    });
  });
}

class _EmptyApi extends Fake implements ApiClient {
  @override
  Future<List<dynamic>> getWhiteboardPages(String boardId) async => [];

  @override
  Future<Map<String, dynamic>> getWhiteboard(String id) async =>
      {'id': id, 'title': '空筆記本', 'data': null};
}
