import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/chat/models/chat_link.dart';
import 'package:oidea/features/chat/platform/page_host.dart';
import 'package:oidea/features/chat/state/channel_list.dart';
import 'package:oidea/features/chat/state/connection.dart';
import 'package:oidea/features/chat/state/conversation.dart';
import 'package:oidea/features/chat/state/desktop_notifier.dart';
import 'package:oidea/features/chat/state/reading.dart';
import 'package:oidea/features/notifications/notification_route.dart';
import 'package:oidea/features/notifications/providers/notifications_provider.dart';

import '../support/chat_fakes.dart';
import '../support/fake_page_host.dart';

void main() {
  late FakeChatServer server;
  late FakePageHost page;
  late ProviderContainer container;
  final opened = <String>[];

  setUp(() {
    opened.clear();
    server = FakeChatServer()
      ..addChannel('c1', name: '業務')
      ..addChannel('d1', name: 'dm:1', type: 'dm', members: {meId, mingId})
      ..addChannel('d2', name: 'dm:2', type: 'dm', members: {meId, mingId, huaId});
    page = FakePageHost(desktopNotice: DesktopNotice.allowed);
  });

  Future<void> start() async {
    container = chatContainer(server, extra: [
      pageHostProvider.overrideWithValue(page),
      openLinkProvider.overrideWithValue(opened.add),
    ]);
    container
      ..listen(channelListProvider, (_, __) {})
      ..listen(desktopNotifierProvider, (_, __) {})
      ..listen(unreadNotificationCountProvider, (_, __) {})
      ..listen(chatOfflineProvider, (_, __) {});
    await settle();
  }

  group('聊天連結', () {
    test('組出來的看得懂；跟後端給的寫法一樣', () {
      expect(chatLink('c1'), '/chat/channel/c1');
      expect(chatLink('c1', messageId: 'm1', threadId: 'p1'), '/chat/channel/c1?messageId=m1&thread=p1');
      expect(parseChatLink(chatLink('c1', messageId: 'm1', threadId: 'p1')),
          (conversation: (channelId: 'c1', threadId: 'p1'), messageId: 'm1'));
      expect(parseChatLink('/chat/channel/c1'), (conversation: channelKey('c1'), messageId: null));
      for (final other in [null, '', '/chat', '/chat/channel/', '/tasks/1', '/projects/board/p1/task/t1']) {
        expect(parseChatLink(other), isNull, reason: '$other');
      }
    });

    test('通知的連結換成前端有的頁面；沒有的不亂跳', () async {
      Future<String?> route(String? link, {bool meetings = false}) =>
          notificationRoute(link, server, meetingsEnabled: meetings);
      expect(await route('/chat/channel/c1?messageId=m1'), '/chat/channel/c1?messageId=m1');
      expect(await route('/projects/board/p1/task/t1'), '/projects/board/p1/task/t1');
      expect(await route('/tasks/t9'), '/projects/board/p1/task/t9');
      expect(await route('/project/task/t9'), '/projects/board/p1/task/t9');
      expect(await route('/attendance/leaves/1'), '/erp/leaves');
      expect(await route('/expenses/1'), '/erp/expenses');
      expect(await route('/meeting/1'), isNull);
      expect(await route('/meeting/1', meetings: true), '/meetings');
      for (final link in [null, '', '/databases/rows/1', 'https://example.com/tasks/1']) {
        expect(await route(link), isNull, reason: '$link');
      }
    });
  });

  group('鈴鐺的數字', () {
    test('開頭抓一次，之後用事件帶的數字，重新連上再對一次', () async {
      server.notifications.add({'id': 'old', 'title': '舊的', 'read': false});
      await start();
      int count() => container.read(unreadNotificationCountProvider);
      expect(count(), 1);
      server.notifyMention(server.post('c1', '@[陳我](u-me) 看一下'));
      await settle();
      expect(count(), 2);
      expect(server.count('getUnreadCount'), 1);

      server.disconnect();
      server.notifications.clear();
      server.ready();
      await settle();
      expect(count(), 0);
    });

    test('讀了頻道，後端會把通知一起標成已讀，數字跟著對', () async {
      await start();
      final message = server.post('c1', '@[陳我](u-me) 看一下');
      server.notifyMention(message);
      await settle();
      expect(container.read(unreadNotificationCountProvider), 1);
      server.notifications.single['read'] = true;
      server.push('channelRead', {'channelId': 'c1', 'unreadCount': 0, 'mentionCount': 0});
      await Future<void>.delayed(const Duration(milliseconds: 1100));
      expect(container.read(unreadNotificationCountProvider), 0);
    });
  });

  group('別處的變動（notificationsChanged）', () {
    test('在別的分頁標成已讀、通知跟著訊息被刪掉：數字用後端給的，開著的清單重抓', () async {
      await start();
      server.notifyMention(server.post('c1', '@[陳我](u-me) 第一則'));
      server.notifyMention(server.post('c1', '@[陳我](u-me) 第二則'));
      await settle();
      final list = container.listen(notificationsListProvider, (_, __) {});
      await settle();
      expect(container.read(unreadNotificationCountProvider), 2);
      expect(list.read().value!.map((n) => n.read), [false, false]);
      final counted = server.count('getUnreadCount');

      // 別的分頁把第一則標成已讀。
      server.notifications.last['read'] = true;
      server.push('notificationsChanged', {'unreadCount': 1});
      await settle();
      expect(container.read(unreadNotificationCountProvider), 1);
      expect(list.read().value!.map((n) => n.read), [false, true]);

      // 第二則的訊息被刪了，通知跟著不見。
      server.notifications.removeAt(0);
      server.push('notificationsChanged', {'unreadCount': 0});
      await settle();
      expect(container.read(unreadNotificationCountProvider), 0);
      expect(list.read().value!.map((n) => n.id), ['n1']);
      expect(server.count('getUnreadCount'), counted, reason: '事件已經帶了數字');
    });
  });

  group('桌面通知', () {
    test('私訊跳通知：寫誰、說什麼，點了跳到那一則', () async {
      await start();
      final message = server.post('d1', '下午@[陳我](u-me)方便嗎');
      await settle();
      final notice = page.notices.single;
      expect((notice.title, notice.body), ('王小明', '下午@陳我方便嗎'));
      notice.onTap();
      expect(opened, ['/chat/channel/d1?messageId=${message['id']}']);

      server.post('d2', '大家好', from: huaId);
      await settle();
      expect(page.notices.last.title, '李小華（王小明、李小華）');
    });

    test('一般頻道的訊息不跳，提到我才跳；同一則不跳兩次', () async {
      await start();
      server.post('c1', '早安');
      await settle();
      expect(page.notices, isEmpty);

      server.notifyMention(server.post('c1', '@[陳我](u-me) 看一下'));
      await settle();
      expect(page.notices.single.title, '王小明 在 #業務 提到你');

      // 私訊裡提到我：訊息與通知兩個事件都會來。
      server.notifyMention(server.post('d1', '@[陳我](u-me) 在嗎'));
      await settle();
      expect(page.notices, hasLength(2));
    });

    test('自己發的不跳；正在看的對話不跳；分頁在背景就跳', () async {
      await start();
      server.post('d1', '我發的', from: meId);
      container.read(visibleConversationsProvider.notifier).show(channelKey('d1'), atLatest: true);
      server.post('d1', '看得到');
      await settle();
      expect(page.notices, isEmpty);

      page.setForeground(false);
      server.post('d1', '看不到');
      await settle();
      expect(page.notices.single.body, '看不到');

      // 開著私訊，但回覆是在沒打開的討論串裡。
      page.setForeground(true);
      server.post('d1', '討論串裡', parentId: server.messages.first['id'] as String);
      await settle();
      expect(page.notices.last.body, '討論串裡');
    });
  });

  testWidgets('連線中斷幾秒內接回來不打擾，久了才說；接回來就收掉', (tester) async {
    container = ProviderContainer(overrides: chatOverrides(server));
    addTearDown(container.dispose);
    container.listen(chatOfflineProvider, (_, __) {});
    server.ready();
    bool offline() => container.read(chatOfflineProvider);

    server.disconnect();
    await tester.pump(const Duration(seconds: 2));
    server.ready();
    await tester.pump(const Duration(seconds: 5));
    expect(offline(), isFalse);

    server.disconnect();
    await tester.pump(const Duration(seconds: 2));
    server.disconnect(); // 重試又失敗，不重新計時
    await tester.pump(const Duration(seconds: 3));
    expect(offline(), isTrue);
    server.ready();
    expect(offline(), isFalse);
  });
}
