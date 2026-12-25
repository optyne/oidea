import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/api_client.dart';
import 'package:oidea/features/chat/presentation/widgets/conversation_view.dart';
import 'package:oidea/features/chat/presentation/widgets/message_attachments.dart';
import 'package:oidea/features/chat/state/conversation.dart';
import 'package:oidea/features/files/presentation/pages/image_viewer_page.dart';

import '../support/chat_fakes.dart';
import '../support/chat_widget.dart';

/// 訊息裡的附件：圖片直接預覽、其他檔案一張卡片，都可以開啟與下載；
/// 簽章網址過期了會先換新的。舊訊息只剩檔名的附件、貼到頻道的白板也在這裡。
void main() {
  final key = channelKey('c1');
  final base = resolvedRestBaseUrl();
  late FakeChatServer server;

  const fresh = 'exp=4102444800';
  const expired = 'exp=1';

  setUp(() => server = FakeChatServer()..addChannel('c1', name: '一般'));
  tearDown(() => imageCache
    ..clear()
    ..clearLiveImages());

  Map<String, dynamic> file(String id, String name, String type, {String? url, String sig = 'abc'}) => {
        'id': id,
        'fileName': name,
        'fileType': type,
        'fileSize': 2048,
        'url': url ?? '/files/$id/content?$fresh&sig=$sig',
      };

  Future<ChatApp> open(WidgetTester tester) =>
      pumpChat(tester, server, ConversationView(conversation: key), size: const Size(800, 700));

  /// 讓這個網址的圖片載得出來。測試環境沒有網路，沒準備的網址一律載入失敗。
  Future<void> serveImage(WidgetTester tester, String path) async {
    final image = (await tester.runAsync(() => createTestImage(width: 4, height: 3)))!;
    imageCache.putIfAbsent(
      NetworkImage('$base${path.substring(1)}'),
      () => OneFrameImageStreamCompleter(SynchronousFuture(ImageInfo(image: image))),
    );
  }

  /// 訊息裡畫出來的圖片網址。
  List<String> imageUrls(WidgetTester tester) => [
        for (final image in tester.widgetList<Image>(
          find.descendant(of: find.byType(MessageAttachments), matching: find.byType(Image)),
        ))
          if (image.image case NetworkImage(:final url)) url,
      ];

  Finder thumbnail() => find.descendant(of: find.byType(MessageAttachments), matching: find.byType(Image));

  /// 等過場動畫（看圖那一頁、提示）跑完。
  Future<void> settle(WidgetTester tester) async {
    await settleChat(tester);
    await tester.pump(const Duration(milliseconds: 400));
    await settleChat(tester);
  }

  Future<void> tap(WidgetTester tester, Finder finder) async {
    await tester.tap(finder);
    await settle(tester);
  }

  /// 點圖片的正中間（上面蓋著一層可以按的區域）。
  Future<void> tapThumbnail(WidgetTester tester) async {
    await tester.tapAt(tester.getCenter(thumbnail()));
    await settle(tester);
  }

  group('圖片', () {
    const path = '/files/f1/content?$fresh&sig=abc';

    testWidgets('直接預覽：用完整的簽章網址，單張是大圖', (tester) async {
      await serveImage(tester, path);
      server.seed('c1', '看一下', files: [file('f1', '草圖.png', 'image/png')]);
      await open(tester);

      expect(imageUrls(tester), ['${base}files/f1/content?$fresh&sig=abc']);
      expect(tester.getSize(thumbnail()), const Size(320, 200));
      expect(find.text('圖片載入失敗，點一下重試'), findsNothing);
      // 圖片不是卡片：沒有檔名那一列，也沒有另外的下載鈕。
      expect(find.byTooltip('下載 草圖.png'), findsNothing);
    });

    testWidgets('點圖片在畫面上看大圖，從那裡可以下載', (tester) async {
      await serveImage(tester, path);
      server.seed('c1', null, files: [file('f1', '草圖.png', 'image/png')]);
      final app = await open(tester);

      await tapThumbnail(tester);

      final viewer = tester.widget<ImageViewerPage>(find.byType(ImageViewerPage));
      expect(viewer.url, '${base}files/f1/content?$fresh&sig=abc');
      expect(viewer.title, '草圖.png');
      expect(app.opened, isEmpty, reason: '圖片不開新分頁');

      await tap(tester, find.byTooltip('下載'));
      expect(app.opened, ['${base}files/f1/content?$fresh&sig=abc&download=1']);
    });

    testWidgets('一則有好幾張時排成小圖，各自打開自己那一張', (tester) async {
      await serveImage(tester, path);
      await serveImage(tester, '/files/f2/content?$fresh&sig=abc');
      server.seed('c1', null, files: [file('f1', '草圖.png', 'image/png'), file('f2', '照片.jpg', 'image/jpeg')]);
      await open(tester);

      expect(imageUrls(tester), hasLength(2));
      expect(tester.getSize(thumbnail().first), const Size(156, 117));

      await tester.tapAt(tester.getCenter(thumbnail().last));
      await settle(tester);
      expect(tester.widget<ImageViewerPage>(find.byType(ImageViewerPage)).title, '照片.jpg');
    });

    testWidgets('瀏覽器不能直接開的圖片（SVG）當一般檔案：一張卡片，開新分頁', (tester) async {
      server.seed('c1', null, files: [file('f3', '商標.svg', 'image/svg+xml')]);
      final app = await open(tester);

      expect(thumbnail(), findsNothing);
      await tap(tester, find.text('商標.svg'));
      expect(find.byType(ImageViewerPage), findsNothing);
      expect(app.opened, ['${base}files/f3/content?$fresh&sig=abc']);
    });
  });

  group('其他檔案', () {
    testWidgets('一張卡片，有檔名與大小；點卡片開新分頁，下載鈕用下載的網址', (tester) async {
      server.seed('c1', '合約在這', files: [file('f1', '合約.pdf', 'application/pdf')]);
      final app = await open(tester);

      expect(thumbnail(), findsNothing);
      expect(find.text('合約.pdf'), findsOneWidget);
      expect(find.text('2.0 KB'), findsOneWidget);
      expect(find.byIcon(Icons.picture_as_pdf), findsOneWidget);

      await tap(tester, find.text('合約.pdf'));
      expect(app.opened, ['${base}files/f1/content?$fresh&sig=abc']);
      expect(find.byType(ImageViewerPage), findsNothing);

      await tap(tester, find.byTooltip('下載 合約.pdf'));
      expect(app.opened.last, '${base}files/f1/content?$fresh&sig=abc&download=1');
      expect(server.count('getMessage'), 0, reason: '網址還沒過期，不用重抓');
    });

    testWidgets('圖片與檔案混在同一則：各用各的樣子', (tester) async {
      await serveImage(tester, '/files/f1/content?$fresh&sig=abc');
      server.seed('c1', null, files: [file('f1', '草圖.png', 'image/png'), file('f2', '報價.xlsx', 'application/vnd.ms-excel')]);
      await open(tester);

      expect(imageUrls(tester), ['${base}files/f1/content?$fresh&sig=abc']);
      expect(find.text('報價.xlsx'), findsOneWidget);
      expect(find.byTooltip('下載 報價.xlsx'), findsOneWidget);
    });

    testWidgets('沒有網址的檔案：看得到檔名，但不能按也沒有下載鈕', (tester) async {
      server.seed('c1', null, files: [file('f1', '合約.pdf', 'application/pdf')..['url'] = null]);
      final app = await open(tester);

      expect(find.byTooltip('下載 合約.pdf'), findsNothing);
      await tap(tester, find.text('合約.pdf'));
      expect(app.opened, isEmpty);
      expect(server.count('getMessage'), 0);
    });
  });

  group('簽章網址過期（畫面開了很久）', () {
    testWidgets('開啟前先重抓這一則，用新的網址；之後下載不用再抓', (tester) async {
      final message = server.seed('c1', null, files: [file('f1', '合約.pdf', 'application/pdf', url: '/files/f1/content?$expired&sig=old')]);
      final app = await open(tester);
      message['files'] = [file('f1', '合約.pdf', 'application/pdf', sig: 'new')];

      await tap(tester, find.text('合約.pdf'));
      expect(server.calls, contains('getMessage ${message['id']}'));
      expect(app.opened, ['${base}files/f1/content?$fresh&sig=new']);

      await tap(tester, find.byTooltip('下載 合約.pdf'));
      expect(app.opened.last, '${base}files/f1/content?$fresh&sig=new&download=1');
      expect(server.count('getMessage'), 1);
    });

    testWidgets('直接按下載也一樣先換新的', (tester) async {
      final message = server.seed('c1', null, files: [file('f1', '合約.pdf', 'application/pdf', url: '/files/f1/content?$expired&sig=old')]);
      final app = await open(tester);
      message['files'] = [file('f1', '合約.pdf', 'application/pdf', sig: 'new')];

      await tap(tester, find.byTooltip('下載 合約.pdf'));
      expect(app.opened, ['${base}files/f1/content?$fresh&sig=new&download=1']);
    });

    testWidgets('重抓不到（訊息已經刪掉）：說明原因，不會開出過期的網址', (tester) async {
      server.seed('c1', null, files: [file('f1', '合約.pdf', 'application/pdf', url: '/files/f1/content?$expired&sig=old')]);
      final app = await open(tester);
      server.failNext('getMessage', httpError(404, {'message': '訊息不存在'}));

      await tap(tester, find.text('合約.pdf'));
      expect(app.opened, isEmpty);
      expect(find.text('訊息不存在'), findsOneWidget);
    });

    testWidgets('連不上時說明，網路好了再按就開得了', (tester) async {
      final message = server.seed('c1', null, files: [file('f1', '合約.pdf', 'application/pdf', url: '/files/f1/content?$expired&sig=old')]);
      final app = await open(tester);
      message['files'] = [file('f1', '合約.pdf', 'application/pdf', sig: 'new')];
      server.failNext('getMessage');

      await tap(tester, find.text('合約.pdf'));
      expect(app.opened, isEmpty);
      expect(find.text('連不上伺服器，請檢查網路'), findsOneWidget);

      await tap(tester, find.text('合約.pdf'));
      expect(app.opened, ['${base}files/f1/content?$fresh&sig=new']);
    });

    testWidgets('圖片載不出來：顯示重試，點一下重抓訊息、換成新的網址', (tester) async {
      const old = '/files/f1/content?$expired&sig=old';
      const renewed = '/files/f1/content?$fresh&sig=new';
      await serveImage(tester, renewed);
      final message = server.seed('c1', null, files: [file('f1', '草圖.png', 'image/png', url: old)]);
      final app = await open(tester);
      expect(find.text('圖片載入失敗，點一下重試'), findsOneWidget);
      expect(server.count('getMessage'), 0, reason: '不會自己一直重抓');
      message['files'] = [file('f1', '草圖.png', 'image/png', url: renewed)];

      await tap(tester, find.text('圖片載入失敗，點一下重試'));

      expect(server.count('getMessage ${message['id']}'), 1);
      expect(imageUrls(tester), ['${base}files/f1/content?$fresh&sig=new']);
      expect(find.text('圖片載入失敗，點一下重試'), findsNothing);

      // 載出來之後就能點開看大圖。
      await tapThumbnail(tester);
      expect(tester.widget<ImageViewerPage>(find.byType(ImageViewerPage)).url, '${base}files/f1/content?$fresh&sig=new');
      expect(app.opened, isEmpty);
    });

    testWidgets('重試時重抓失敗：說明原因，還是可以再試', (tester) async {
      server.seed('c1', null, files: [file('f1', '草圖.png', 'image/png', url: '/files/f1/content?$expired&sig=old')]);
      await open(tester);
      server.failNext('getMessage');

      await tap(tester, find.text('圖片載入失敗，點一下重試'));
      expect(find.text('連不上伺服器，請檢查網路'), findsOneWidget);
      expect(find.text('圖片載入失敗，點一下重試'), findsOneWidget);

      await tap(tester, find.text('圖片載入失敗，點一下重試'));
      expect(server.count('getMessage'), 2);
    });
  });

  group('舊訊息只剩檔名的附件', () {
    testWidgets('顯示檔名並說明已經打不開，點了沒有反應', (tester) async {
      server.seed('c1', '舊的合約', type: 'file', metadata: {'url': '/uploads/old.pdf', 'fileName': '舊合約.pdf'});
      final app = await open(tester);

      final legacy = find.text('舊合約.pdf（舊附件，已無法開啟）');
      expect(legacy, findsOneWidget);
      expect(find.byType(MessageAttachments), findsNothing);
      expect(find.byTooltip('下載 舊合約.pdf'), findsNothing);

      await tap(tester, legacy);
      expect(app.opened, isEmpty);
      expect(find.byType(ImageViewerPage), findsNothing);
      expect(server.count('getMessage'), 0);
      expect(server.count('getFile'), 0);
    });

    testWidgets('連檔名都沒有就寫「附件」', (tester) async {
      server.seed('c1', null, type: 'image', metadata: {'url': '/uploads/old.png'});
      await open(tester);
      expect(find.text('附件（舊附件，已無法開啟）'), findsOneWidget);
    });

    testWidgets('有新格式的檔案時用新的，不會兩邊都顯示', (tester) async {
      server.seed(
        'c1',
        null,
        type: 'file',
        metadata: {'url': '/uploads/old.pdf', 'fileName': '合約.pdf'},
        files: [file('f1', '合約.pdf', 'application/pdf')],
      );
      await open(tester);
      expect(find.byType(MessageAttachments), findsOneWidget);
      expect(find.textContaining('舊附件'), findsNothing);
    });

    testWidgets('一般訊息沒有這一列', (tester) async {
      server.seed('c1', '只有文字');
      await open(tester);
      expect(find.textContaining('舊附件'), findsNothing);
      expect(find.byType(MessageAttachments), findsNothing);
    });
  });

  group('貼到頻道的白板', () {
    testWidgets('一張卡片，按「開啟白板」進那一塊白板', (tester) async {
      server.seed('c1', null, type: 'whiteboard', metadata: {'whiteboardId': 'wb-9', 'title': '流程圖'});
      final app = await open(tester);

      expect(find.descendant(of: find.byType(WhiteboardCard), matching: find.text('流程圖')), findsOneWidget);
      await tap(tester, find.text('開啟白板'));
      expect(app.location, '/whiteboard/canvas/wb-9');
    });

    testWidgets('白板改名、被刪掉（messageUpdated）：卡片跟著變，刪掉的不能再開', (tester) async {
      final message = server.seed('c1', null, type: 'whiteboard', metadata: {'whiteboardId': 'wb-9', 'title': '流程圖'});
      final app = await open(tester);
      Finder inCard(String text) => find.descendant(of: find.byType(WhiteboardCard), matching: find.text(text));
      TextButton button() => tester.widget(find.widgetWithText(TextButton, '開啟白板'));
      expect(inCard('白板已刪除'), findsNothing);
      expect(button().onPressed, isNotNull);

      message['metadata'] = {'whiteboardId': 'wb-9', 'title': '新流程圖'};
      server.push('messageUpdated', message);
      await settle(tester);
      expect(inCard('新流程圖'), findsOneWidget);
      expect(inCard('流程圖'), findsNothing);

      message['metadata'] = {'whiteboardId': 'wb-9', 'title': '新流程圖', 'deleted': true};
      server.push('messageUpdated', message);
      await settle(tester);
      expect(inCard('新流程圖'), findsOneWidget);
      expect(inCard('白板已刪除'), findsOneWidget);
      expect(button().onPressed, isNull);
      final before = app.location;
      await tap(tester, find.text('開啟白板'));
      expect(app.location, before);
    });

    testWidgets('沒有標題時寫「未命名的白板」', (tester) async {
      server.seed('c1', null, type: 'whiteboard', metadata: {'whiteboardId': 'wb-9'});
      await open(tester);
      expect(find.descendant(of: find.byType(WhiteboardCard), matching: find.text('未命名的白板')), findsOneWidget);
    });
  });
}
