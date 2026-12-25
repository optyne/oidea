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
  });

  testWidgets('手機寬度放得下，清單看得到誰傳的、在哪個頻道', (tester) async {
    final app = await openFiles(tester, size: const Size(360, 740));
    await app.tap(find.byTooltip('清單檢視'));
    expect(find.textContaining('上傳者：王小明 · 在「全公司」'), findsOneWidget);
  });
}
