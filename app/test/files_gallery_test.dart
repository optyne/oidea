import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/api_client.dart';
import 'package:oidea/features/files/presentation/pages/image_viewer_page.dart';

import 'support/chat_fakes.dart';
import 'support/running_app.dart';

/// 檔案庫：後端給的是相對的簽章網址，圖片要看得到、檔案要能下載。
void main() {
  late FakeChatServer server;
  final base = resolvedRestBaseUrl();

  setUp(() {
    server = FakeChatServer()
      ..addChannel('c1', name: '全公司', isDefault: true)
      ..addFile('f1', '合約.pdf', 'application/pdf')
      ..addFile('f2', '草圖.png', 'image/png', channelId: 'c1')
      ..addFile('f3', '商標.svg', 'image/svg+xml');
  });

  Future<RunningApp> openFiles(WidgetTester tester, {Size size = const Size(1280, 800)}) =>
      runOidea(tester, server, location: '/files', size: size);

  Finder menuOf(String name) => find.byTooltip('「$name」的更多動作');

  List<String> imageUrls(WidgetTester tester) => [
        for (final image in tester.widgetList<Image>(find.byType(Image)))
          if (image.image case NetworkImage(:final url)) url,
      ];

  testWidgets('縮圖用完整的簽章網址；瀏覽器不能直接開的圖片只放圖示', (tester) async {
    await openFiles(tester);
    expect(imageUrls(tester), ['${base}files/f2/content?exp=4102444800&sig=abc']);
  });

  testWidgets('點圖片在畫面上看，也能從那裡下載', (tester) async {
    final app = await openFiles(tester);
    await app.tap(find.text('草圖.png'));

    expect(find.byType(ImageViewerPage), findsOneWidget);
    await app.tap(find.byTooltip('下載'));
    expect(app.opened, ['${base}files/f2/content?exp=4102444800&sig=abc&download=1']);
  });

  testWidgets('點其他檔案開新分頁，選單裡可以下載', (tester) async {
    final app = await openFiles(tester);
    await app.tap(find.text('合約.pdf'));
    expect(app.opened.single, '${base}files/f1/content?exp=4102444800&sig=abc');

    await app.tap(menuOf('合約.pdf'));
    await app.tap(find.text('下載'));
    expect(app.opened.last, '${base}files/f1/content?exp=4102444800&sig=abc&download=1');
  });

  group('簽章網址過期（畫面開了很久）', () {
    const expired = '/files/f1/content?exp=1&sig=old';

    testWidgets('開啟、下載前先換一份新的網址', (tester) async {
      server.library.firstWhere((f) => f['id'] == 'f1')['url'] = expired;
      final app = await openFiles(tester);

      await app.tap(find.text('合約.pdf'));
      expect(server.calls, contains('getFile f1'));
      expect(app.opened.single, '${base}files/f1/content?exp=4102444800&sig=fresh');

      await app.tap(menuOf('合約.pdf'));
      await app.tap(find.text('下載'));
      expect(app.opened.last, '${base}files/f1/content?exp=4102444800&sig=fresh&download=1');
    });

    testWidgets('換不到新的（檔案已經刪掉）就說明，不會開出過期的網址', (tester) async {
      server.library.firstWhere((f) => f['id'] == 'f1')['url'] = expired;
      final app = await openFiles(tester);
      server.failNext('getFile', httpError(404, {'message': '檔案不存在'}));
      await app.tap(find.text('合約.pdf'));
      expect(app.opened, isEmpty);
      expect(find.text('檔案不存在'), findsOneWidget);
    });

    testWidgets('縮圖載不出來就重抓清單換新的網址，同一個網址只抓一次', (tester) async {
      final f2 = server.library.firstWhere((f) => f['id'] == 'f2');
      f2['url'] = '/files/f2/content?exp=1&sig=old';
      final app = await openFiles(tester);
      await app.settle();
      // 後端一直給過期的網址也只重抓一次，不會繞圈。
      expect(server.count('browseWorkspaceFiles'), 2);
      expect(imageUrls(tester), ['${base}files/f2/content?exp=1&sig=old']);

      // 換一個過期的網址（下一輪）：重抓之後拿到新的。
      f2['url'] = '/files/f2/content?exp=2&sig=old';
      final release = server.hold('browseWorkspaceFiles');
      await tester.tap(find.byTooltip('重新載入'));
      await tester.pump();
      f2['url'] = '/files/f2/content?exp=4102444800&sig=new';
      release();
      await app.settle();
      await app.settle();
      expect(server.count('browseWorkspaceFiles'), 4);
      expect(imageUrls(tester), ['${base}files/f2/content?exp=4102444800&sig=new']);
    });
  });

  testWidgets('網址是空的就說明，不會按了沒反應', (tester) async {
    server.library.first['url'] = null;
    final app = await openFiles(tester);
    await app.tap(find.text('商標.svg'));
    expect(app.opened, isEmpty);
    expect(find.text('檔案打不開，請再試一次'), findsOneWidget);
  });

  testWidgets('載入失敗說明原因，重試就好，不會說「還沒有檔案」', (tester) async {
    server.failNext('browseWorkspaceFiles');
    final app = await openFiles(tester);
    expect(find.text('連不上伺服器，請檢查網路'), findsOneWidget);
    expect(find.text('目前還沒有檔案'), findsNothing);

    await app.tap(find.text('重試'));
    expect(find.text('合約.pdf'), findsOneWidget);
  });

  testWidgets('換分類很快時，慢回來的舊結果不會蓋掉新的', (tester) async {
    final app = await openFiles(tester);
    final releaseOld = server.hold('browseWorkspaceFiles');
    await app.tap(find.widgetWithText(ChoiceChip, 'PDF'));
    await app.tap(find.widgetWithText(ChoiceChip, '圖片'));
    expect(find.text('草圖.png'), findsOneWidget);

    server.library.clear();
    releaseOld();
    await app.settle();
    expect(find.text('草圖.png'), findsOneWidget);
  });

  group('刪除', () {
    testWidgets('一般成員只能刪自己上傳的', (tester) async {
      server
        ..myRole = 'member'
        ..addFile('f4', '我的.txt', 'text/plain', from: meId);
      final app = await openFiles(tester);

      await app.tap(menuOf('合約.pdf'));
      expect(find.text('移動到資料夾…'), findsOneWidget);
      expect(find.text('刪除'), findsNothing);
      await tester.tapAt(const Offset(1200, 500)); // 點旁邊，關掉選單
      await app.settle();

      await app.tap(menuOf('我的.txt'));
      await app.tap(find.text('刪除'));
      await app.tap(find.widgetWithText(FilledButton, '刪除'));
      expect(server.count('deleteFile f4'), 1);
      expect(find.text('我的.txt'), findsNothing);
    });

    testWidgets('管理員可以刪別人的；失敗說明原因', (tester) async {
      server
        ..myRole = 'admin'
        ..failNext('deleteFile', httpError(403, {'message': '只有上傳者或工作空間管理員可以刪除檔案'}));
      final app = await openFiles(tester);
      await app.tap(menuOf('合約.pdf'));
      await app.tap(find.text('刪除'));
      await app.tap(find.widgetWithText(FilledButton, '刪除'));
      expect(find.text('只有上傳者或工作空間管理員可以刪除檔案'), findsOneWidget);
      expect(find.text('合約.pdf'), findsOneWidget);
    });

    testWidgets('是訊息裡唯一的內容（400 file_in_use）：照後端的說明，檔案留著', (tester) async {
      server.myRole = 'admin';
      final app = await openFiles(tester);
      for (final body in [
        {'code': 'file_in_use', 'message': '這是訊息裡唯一的內容，請直接刪除那則訊息'},
        {'code': 'file_in_use', 'message': 'File is the only content of its message'},
      ]) {
        server.failNext('deleteFile', httpError(400, body));
        await app.tap(menuOf('合約.pdf'));
        await app.tap(find.text('刪除'));
        await app.tap(find.widgetWithText(FilledButton, '刪除'));
        expect(find.text('這是訊息裡唯一的內容，請直接刪除那則訊息'), findsOneWidget, reason: '$body');
        expect(find.text('合約.pdf'), findsOneWidget);
        // 等提示消失，下一輪才不會看到上一輪的。
        await tester.pump(const Duration(seconds: 6));
        await app.settle();
      }
    });
  });

  testWidgets('手機寬度放得下，清單看得到誰傳的、在哪個頻道', (tester) async {
    final app = await openFiles(tester, size: const Size(360, 740));
    await app.tap(find.byTooltip('清單檢視'));
    expect(find.textContaining('上傳者：王小明 · 在「全公司」'), findsOneWidget);
  });
}
