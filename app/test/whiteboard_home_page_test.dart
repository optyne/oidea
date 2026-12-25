import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/whiteboard/presentation/pages/whiteboard_home_page.dart';

import 'support/whiteboard_fakes.dart';

void main() {
  Future<void> menu(WidgetTester tester, String item) async {
    await tester.tap(find.byTooltip('更多'));
    await tester.pumpAndSettle();
    await tester.tap(find.text(item));
    await tester.pumpAndSettle();
  }

  testWidgets('卡片：縮圖、名稱、更新時間、頁數；點下去直接進畫布', (tester) async {
    final api = FakeBoardApi(
      boards: [
        boardJson('b-1',
            title: '產品流程',
            updatedAt: DateTime.now().toUtc().toIso8601String(),
            pageCount: 3,
            thumbnailUrl: '/whiteboard/b-1/pages/p-1/thumbnail?exp=1&sig=x&v=2'),
        boardJson('b-2', title: '還沒畫', updatedAt: '2020-03-04T02:00:00.000Z'),
      ],
      pages: {
        'b-1': [pageJson('p-1')],
      },
    );
    final app = BoardApp(api: api);
    await app.pump(tester);

    expect(find.textContaining(RegExp(r'^更新於 今天 \d\d:\d\d・3 頁$')), findsOneWidget);
    expect(find.text('更新於 2020 年 3 月 4 日'), findsOneWidget);
    // 縮圖網址是相對 /api 的，要補上主機才抓得到；沒有縮圖的只畫圖示
    final thumbnail = tester.widget<Image>(find.byType(Image)).image as NetworkImage;
    expect(thumbnail.url, matches(RegExp(r'^https?://.+/api/whiteboard/b-1/pages/p-1/thumbnail\?exp=1&sig=x&v=2$')));

    await tester.tap(find.text('產品流程'));
    await tester.pumpAndSettle();
    expect(app.location, '/whiteboard/canvas/b-1');
    expect(app.canvas.last('init')['pageId'], 'p-1');
  });

  group('縮圖的簽章網址過期了載不出來', () {
    // 測試環境沒有網路，縮圖一律載入失敗。
    String shown(WidgetTester tester) => (tester.widget<Image>(find.byType(Image)).image as NetworkImage).url;

    testWidgets('重抓一次清單換新的網址；新網址載不出來（沒過期）不再抓', (tester) async {
      final api = _FreshOnRefetch(boards: [
        boardJson('b-1', title: '產品流程', thumbnailUrl: '/whiteboard/b-1/pages/p-1/thumbnail?exp=2&sig=old'),
      ]);
      await BoardApp(api: api).pump(tester);
      await tester.pumpAndSettle();
      expect(api.listed, 2);
      expect(shown(tester), endsWith('exp=4102444800&sig=new'));
      expect(find.text('產品流程'), findsOneWidget);
    });

    testWidgets('重抓回來還是同一個過期的網址：只抓那一次', (tester) async {
      final api = FakeBoardApi(boards: [
        boardJson('b-1', title: '產品流程', thumbnailUrl: '/whiteboard/b-1/pages/p-1/thumbnail?exp=3&sig=stale'),
      ]);
      await BoardApp(api: api).pump(tester);
      await tester.pumpAndSettle();
      expect(api.listed, 2);
      expect(shown(tester), endsWith('sig=stale'));
    });
  });

  testWidgets('還沒有白板：有引導，按了就建一個並直接進畫布；沒填名稱也可以', (tester) async {
    final api = FakeBoardApi();
    final app = BoardApp(api: api);
    await app.pump(tester);
    expect(find.text('還沒有白板'), findsOneWidget);

    await tester.tap(find.text('建立第一個白板'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('建立並開始畫'));
    await tester.pumpAndSettle();
    expect(api.calls, ['create:ws-1:未命名白板']);
    expect(app.location, '/whiteboard/canvas/b-new');
    expect(find.text('畫布在這裡'), findsOneWidget);
  });

  testWidgets('新增：填名稱按 Enter；建立失敗會說明，不會跳走', (tester) async {
    final api = FakeBoardApi(boards: [boardJson('b-1')]);
    final app = BoardApp(api: api);
    await app.pump(tester);
    Future<void> create() async {
      await tester.tap(find.text('新增白板'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), ' 週會 ');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pumpAndSettle();
    }

    api.failing = true;
    await create();
    expect(find.textContaining('沒有建立成功'), findsOneWidget);
    expect(app.location, '/whiteboard');

    api.failing = false;
    await create();
    expect(api.calls, ['create:ws-1:週會', 'create:ws-1:週會']);
    expect(app.location, '/whiteboard/canvas/b-new');
  });

  testWidgets('改名：帶入原本的名稱，空白不能送，改完列表跟著變', (tester) async {
    final api = FakeBoardApi(boards: [boardJson('b-1', title: '舊名字')]);
    final app = BoardApp(api: api);
    await app.pump(tester);
    await menu(tester, '改名');
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, '舊名字');

    await tester.enterText(find.byType(TextField), '   ');
    await tester.tap(find.widgetWithText(FilledButton, '改名'));
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsOneWidget);
    expect(api.calls, isEmpty);

    await tester.enterText(find.byType(TextField), '新名字');
    await tester.tap(find.widgetWithText(FilledButton, '改名'));
    await tester.pumpAndSettle();
    expect(api.calls, ['rename:b-1:新名字']);
    expect(find.text('新名字'), findsOneWidget);
    expect(find.text('舊名字'), findsNothing);
  });

  testWidgets('刪除：一定先確認；取消就不刪；失敗會說明', (tester) async {
    final api = FakeBoardApi(boards: [boardJson('b-1', title: '不要了')]);
    final app = BoardApp(api: api);
    await app.pump(tester);

    await menu(tester, '刪除');
    expect(find.textContaining('確定要刪除「不要了」嗎'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(api.calls, isEmpty);

    api.failing = true;
    await menu(tester, '刪除');
    await tester.tap(find.widgetWithText(FilledButton, '刪除'));
    await tester.pumpAndSettle();
    expect(find.textContaining('沒有刪除成功'), findsOneWidget);
    expect(find.text('不要了'), findsOneWidget);

    api.failing = false;
    await menu(tester, '刪除');
    await tester.tap(find.widgetWithText(FilledButton, '刪除'));
    await tester.pumpAndSettle();
    expect(api.calls, ['delete:b-1', 'delete:b-1']);
    expect(find.text('還沒有白板'), findsOneWidget);
  });

  test('更新時間的寫法', () {
    final now = DateTime(2026, 1, 2, 9, 30);
    String label(DateTime t) => boardTimeLabel(t.toUtc(), now);
    expect(label(DateTime(2026, 1, 2, 9, 5)), '今天 09:05');
    expect(label(DateTime(2026, 1, 2, 9, 31)), '今天 09:31');
    expect(label(DateTime(2026, 1, 1, 23, 59)), '昨天 23:59');
    expect(label(DateTime(2025, 12, 31)), '2025 年 12 月 31 日');
    expect(boardTimeLabel(DateTime(2026, 3, 4), DateTime(2026, 12, 25)), '3 月 4 日');
  });
}

/// 第一次給的縮圖網址已經過期，之後給新的。
class _FreshOnRefetch extends FakeBoardApi {
  _FreshOnRefetch({super.boards});

  @override
  Future<List<dynamic>> getWhiteboards(String workspaceId) async {
    final result = await super.getWhiteboards(workspaceId);
    boards.single['thumbnailUrl'] = '/whiteboard/b-1/pages/p-1/thumbnail?exp=4102444800&sig=new';
    return result;
  }
}
