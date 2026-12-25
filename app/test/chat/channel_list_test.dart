import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/api_client.dart';
import 'package:oidea/features/chat/data/chat_api.dart';
import 'package:oidea/features/chat/models/chat_models.dart';
import 'package:oidea/features/chat/platform/page_host.dart';
import 'package:oidea/features/chat/state/channel_list.dart';
import 'package:oidea/features/chat/state/chat_event_bus.dart';
import 'package:oidea/features/chat/state/conversation.dart';
import 'package:oidea/features/chat/state/message_actions.dart';
import 'package:oidea/features/chat/state/presence.dart';
import 'package:oidea/features/chat/state/reading.dart';
import 'package:oidea/features/chat/state/typing.dart';

import '../support/chat_fakes.dart';
import '../support/fake_page_host.dart';

void main() {
  late FakeChatServer server;
  late FakePageHost page;
  late ProviderContainer container;

  setUp(() {
    server = FakeChatServer()
      ..addChannel('all', name: '全公司', isDefault: true)
      ..addChannel('c1', name: '業務')
      ..addChannel('c2', name: '設計')
      ..addChannel('open', name: '午餐', members: {mingId})
      ..addChannel('d1', name: 'dm:1', type: 'dm', members: {meId, mingId});
    page = FakePageHost();
  });

  Future<void> start() async {
    container = chatContainer(server, extra: [pageHostProvider.overrideWithValue(page)]);
    container
      ..listen(channelListProvider, (_, __) {})
      ..listen(readMarkerProvider, (_, __) {});
    await settle();
  }

  ChannelListState list() => container.read(channelListProvider);
  Channel channel(String id) => list().byId(id)!;

  /// 打開一個對話，停在最底下。
  ConversationController view(ConversationKey key, {bool atLatest = true}) {
    container.listen(conversationProvider(key), (_, __) {});
    container.read(visibleConversationsProvider.notifier).show(key, atLatest: atLatest);
    return container.read(conversationProvider(key).notifier)..attach();
  }

  /// 標記已讀會等 400 毫秒，把連續的合成一次。
  Future<void> waitForMark() async {
    await Future<void>.delayed(const Duration(milliseconds: 450));
    await settle();
  }

  test('分成頻道、私訊、可以瀏覽的公開頻道；全公司排最前面', () async {
    await start();
    expect(list().joined.map((c) => c.displayName), ['全公司', '業務', '設計']);
    expect(list().directMessages.map((c) => c.displayName), ['王小明']);
    expect(list().public.map((c) => c.displayName), ['全公司', '午餐', '業務', '設計']);
    expect(channel('open').isMember, isFalse);
  });

  test('私訊照最近有訊息的時間排；剛開、還沒有訊息的也排得到前面', () async {
    server.seed('d1', '早');
    server.addChannel('d2', name: 'dm:2', type: 'dm', members: {meId, huaId});
    await start();
    expect(list().directMessages.map((c) => c.displayName), ['李小華', '王小明']);
    server.post('d1', '在嗎');
    await settle();
    expect(list().directMessages.map((c) => c.displayName), ['王小明', '李小華']);
  });

  group('未讀與提及', () {
    test('別人發的才加，自己的不加', () async {
      await start();
      server.post('c1', '一');
      server.post('c1', '二');
      server.post('c1', '我自己在別台發的', from: meId);
      await settle();
      expect(channel('c1').unreadCount, 2);
      expect(channel('c2').unreadCount, 0);
    });

    test('提到我或所有人才算提及；討論串裡提到我，算提及不算未讀', () async {
      final id = server.seed('c1', '主訊息', from: meId)['id'] as String;
      await start();
      server.post('c1', '@[陳我]($meId) 看一下');
      server.post('c1', '@[李小華]($huaId) 看一下');
      await settle();
      expect((channel('c1').unreadCount, channel('c1').mentionCount), (2, 1));

      server.post('c1', '@[所有人](all) 回覆', parentId: id);
      server.post('c1', '一般回覆', parentId: id);
      await settle();
      expect((channel('c1').unreadCount, channel('c1').mentionCount), (2, 2));
    });

    test('舊式的 @帳號 也認得', () async {
      await start();
      server.post('c1', 'hi @me');
      await settle();
      expect(channel('c1').mentionCount, 1);
    });

    test('總數：提及已經算在未讀裡，不重複加', () async {
      await start();
      server.post('c1', '@[陳我]($meId) 看一下');
      server.post('c1', '一般');
      server.post('d1', '私訊');
      await settle();
      expect(container.read(chatBadgeProvider), (count: 3, mentioned: true));
    });

    test('正在看的頻道不加，並告訴後端讀到哪；連續幾則只標一次', () async {
      await start();
      view(channelKey('c1'));
      await settle();
      server.post('c1', '一');
      server.post('c1', '二');
      final last = server.post('c1', '三');
      await settle();
      expect(channel('c1').unreadCount, 0);

      await waitForMark();
      expect(server.calls.where((c) => c.startsWith('markChannelRead')), ['markChannelRead c1 ${last['id']}']);
      expect(channel('c1').lastReadAt, DateTime.parse(last['createdAt'] as String));
    });

    test('分頁在背景：照樣算未讀、不標已讀；回到前景才標', () async {
      await start();
      view(channelKey('c1'));
      await settle();
      page.setForeground(false);
      server.post('c1', '你不在的時候');
      await settle();
      await waitForMark();
      expect(channel('c1').unreadCount, 1);
      expect(server.count('markChannelRead'), 0);

      page.setForeground(true);
      await settle();
      expect(channel('c1').unreadCount, 0, reason: '畫面先清掉，不等後端');
      await waitForMark();
      expect(server.count('markChannelRead'), 1);
    });

    test('往上捲、看不到最新一則：算未讀、不標已讀', () async {
      await start();
      view(channelKey('c1'), atLatest: false);
      await settle();
      server.post('c1', '新的');
      await waitForMark();
      expect(channel('c1').unreadCount, 1);
      expect(server.count('markChannelRead'), 0);
    });

    test('另一個分頁讀了，這邊同步歸零', () async {
      server.seedMany('c1', 3);
      await start();
      expect(channel('c1').unreadCount, 3);
      server.push('channelRead', {
        'channelId': 'c1',
        'lastReadAt': server.now.toIso8601String(),
        'unreadCount': 0,
        'mentionCount': 0,
      });
      await settle();
      expect(channel('c1').unreadCount, 0);
    });

    test('討論串開著：清那一串的提及，不動頻道的已讀位置', () async {
      final id = server.seed('c1', '主訊息', from: meId)['id'] as String;
      await start();
      final thread = (channelId: 'c1', threadId: id);
      view(thread);
      await settle();
      expect(server.count('markChannelRead'), 0, reason: '還沒有別人的回覆，沒有東西要清');
      server.post('c1', '@[陳我]($meId) 回你', parentId: id);
      await settle();
      expect(channel('c1').mentionCount, 0);
      await waitForMark();
      expect(server.calls.where((c) => c.startsWith('markChannelRead')), ['markChannelRead c1 thread=$id']);
    });

    test('標記失敗：看到下一則時會再標', () async {
      await start();
      view(channelKey('c1'));
      await settle();
      server
        ..failNext('markChannelRead')
        ..post('c1', '一');
      await waitForMark();
      server.post('c1', '二');
      await waitForMark();
      expect(server.count('markChannelRead'), 2);
      expect(channel('c1').unreadCount, 0);
    });

    test('刪掉還沒讀的訊息，數字跟著後端重算', () async {
      await start();
      final m = server.post('c1', '發錯了');
      await settle();
      expect(channel('c1').unreadCount, 1);
      server.remove(m['id'] as String);
      await settle();
      expect(channel('c1').unreadCount, 0);
    });
  });

  group('清單的變動', () {
    test('沒見過的頻道來了訊息：重抓清單', () async {
      await start();
      server
        ..addChannel('d9', name: 'dm:9', type: 'dm', members: {meId, huaId})
        ..post('d9', '嗨', from: huaId);
      await settle();
      expect(channel('d9').displayName, '李小華');
      expect(channel('d9').unreadCount, 1);
    });

    test('重連後以後端的數字為準；重抓期間進來的新訊息不會漏算或多算', () async {
      await start();
      server.disconnect();
      server.post('c1', '斷線時');
      final release = server.hold('getChannels');
      server.ready();
      await settle();
      server.post('c1', '重抓途中');
      await settle();
      release();
      await settle();
      expect(channel('c1').unreadCount, 2);
    });

    test('改名、改說明馬上看得到', () async {
      await start();
      server.push('channelUpdated', {'id': 'c1', 'name': '業務部', 'description': '接單', 'topic': null, 'memberCount': 9});
      await settle();
      expect(channel('c1').title, '#業務部');
      expect(channel('c1').description, '接單');
      expect(channel('c1').memberCount, 9);
    });

    test('被移出：私人頻道不見，公開頻道變成未加入；都說得出原因', () async {
      server.addChannel('secret', name: '薪資', type: 'private');
      await start();
      server.push('channelRemoved', {'channelId': 'secret', 'reason': 'removed'});
      await settle();
      expect(list().byId('secret'), isNull);
      expect(list().lastRemoved!.explanation, '你已被移出#薪資');

      server.post('c1', '未讀');
      await server.removeChannelMember('c1', meId);
      server.push('channelRemoved', {'channelId': 'c1', 'reason': 'removed'});
      await settle();
      expect(channel('c1').isMember, isFalse);
      expect(channel('c1').unreadCount, 0);
      expect(list().joined.map((c) => c.id), isNot(contains('c1')));

      server.push('channelRemoved', {'channelId': 'c2', 'reason': 'deleted'});
      await settle();
      expect(list().byId('c2'), isNull);
      expect(list().lastRemoved!.explanation, '#設計 已經被刪除');
    });

    test('被移出整個工作空間：清單清掉並說明，不會留著點了才 403 的頻道', () async {
      await start();
      // 後端對每個頻道各送一次「被移出」，之後這個工作空間的接口都是 403。
      server.failNext('getChannels', httpError(403, {'message': '非此工作空間成員'}));
      for (final id in ['all', 'c1', 'c2', 'd1']) {
        server.push('channelRemoved', {'channelId': id, 'reason': 'removed'});
      }
      await settle();
      expect(list().channels, isEmpty);
      expect(list().error, '你已經不在這個工作空間了');
      expect(container.read(chatBadgeProvider).count, 0);

      // 不會一直重試。
      final calls = server.count('getChannels');
      await Future<void>.delayed(const Duration(seconds: 3));
      expect(server.count('getChannels'), calls);

      // 之後不管誰要它重抓（重新連上、按「重試」），都不再問，說明也留著。
      server.ready();
      container.read(channelListProvider.notifier).retry();
      await container.read(channelListProvider.notifier).load();
      await settle();
      expect(server.count('getChannels'), calls);
      expect(list().error, '你已經不在這個工作空間了');
    });

    test('一打開就是 403（還沒載入過）：一樣說明原因，不排重試', () async {
      server.failNext('getChannels', httpError(403, {'message': '非此工作空間成員'}));
      await start();
      expect(list().error, '你已經不在這個工作空間了');
      await Future<void>.delayed(const Duration(seconds: 3));
      container.read(channelListProvider.notifier).retry();
      await settle();
      expect(server.count('getChannels'), 1);
      expect(list().error, '你已經不在這個工作空間了');
    });

    test('別的工作空間的頻道與訊息不會混進來，也不會每一則都重抓', () async {
      server.addChannel('other', name: '別家公司');
      server.channels['other']!['workspaceId'] = 'w2';
      await start();
      expect(list().byId('other'), isNull);

      server.push('channelAdded', server.summary('other'));
      await settle();
      expect(list().byId('other'), isNull);

      final calls = server.count('getChannels');
      server.post('other', '一');
      server.post('other', '二');
      await settle();
      server.post('other', '三');
      await settle();
      expect(server.count('getChannels'), calls);
      expect(list().byId('other'), isNull);
      expect(container.read(chatBadgeProvider).count, 0);
    });

    test('沒見過的頻道來訊息：重抓一次就好；抓不到的不再抓，重新連上才再試', () async {
      server.addChannel('ghost', name: '看不到', type: 'private', members: {mingId});
      await start();
      final calls = server.count('getChannels');
      server.post('ghost', '一');
      await settle();
      server.post('ghost', '二');
      await settle();
      expect(server.count('getChannels'), calls + 1);

      server.ready();
      await settle();
      server.post('ghost', '三');
      await settle();
      expect(server.count('getChannels'), calls + 3);
    });

    test('還沒加入的公開頻道被提到：打開看過，提及就清掉', () async {
      final last = server.seed('open', '@[陳我]($meId) 來吃飯');
      server.channels['open']!['mentionCount'] = 1;
      await start();
      expect(channel('open').isMember, isFalse);
      expect(container.read(chatBadgeProvider), (count: 1, mentioned: true));

      view(channelKey('open'));
      await settle();
      await waitForMark();
      expect(server.calls.where((c) => c.startsWith('markChannelRead')), ['markChannelRead open ${last['id']}']);
      expect(channel('open').mentionCount, 0);
      expect(container.read(chatBadgeProvider), (count: 0, mentioned: false));

      // 沒有提及的時候不用一直標：未加入的頻道沒有「讀到哪」。
      server.post('open', '一般訊息');
      await settle();
      await waitForMark();
      expect(server.count('markChannelRead'), 1);
    });

    test('移出成員：後端都回頻道資料；移出的是自己，回來的是「已經不是成員」的頻道', () async {
      await start();
      final api = container.read(chatApiProvider);
      final detail = await api.removeMember('c1', mingId);
      expect(detail!.channel.id, 'c1');
      expect(detail.channel.isMember, isTrue);
      expect(detail.members.map((m) => m.user.id), isNot(contains(mingId)));

      final mine = await api.removeMember('c1', meId);
      expect(mine!.channel.id, 'c1');
      expect(mine.channel.isMember, isFalse);
    });

    test('移出成員：回應裡沒有頻道就當作沒有資料，不解析成空的頻道', () async {
      await start();
      final api = ChatApi(_OkOnly());
      expect(await api.removeMember('c1', meId), isNull);
    });

    test('加入、離開、建立、開私訊：不等後端推事件，畫面就更新', () async {
      await start();
      final controller = container.read(channelListProvider.notifier);
      await controller.join('open');
      await settle();
      expect(channel('open').isMember, isTrue);

      await controller.leave('open');
      await settle();
      expect(channel('open').isMember, isFalse);

      final made = await controller.create(name: '專案 A', isPrivate: true, memberIds: [mingId]);
      await settle();
      expect(channel(made.id).type, ChannelType.private);

      final dm = await controller.openDm([mingId]);
      expect(dm.id, 'd1', reason: '同一群人永遠是同一個私訊');
    });

    test('載入失敗說得出原因，重試就好', () async {
      server.failNext('getChannels');
      await start();
      expect(list().loaded, isFalse);
      expect(list().error, '連不上伺服器，請檢查網路');
      container.read(channelListProvider.notifier).retry();
      await settle();
      expect(list().loaded, isTrue);
    });
  });

  group('上線與輸入中', () {
    test('清單帶來的與即時的都算；抓取途中的事件不會被舊回應蓋掉', () async {
      server.online.add(mingId);
      await start();
      expect(container.read(onlineUsersProvider), containsAll([meId, mingId]));

      final releaseChannels = server.hold('getChannels');
      final releaseMembers = server.hold('getWorkspaceMembers');
      server.ready();
      await settle();
      server.push('presence', {'userId': mingId, 'online': false});
      await settle();
      releaseChannels();
      releaseMembers();
      await settle();
      expect(container.read(onlineUsersProvider), isNot(contains(mingId)));
    });

    test('輸入中：停止、發出訊息、或太久沒動靜就消失', () async {
      await start();
      container.listen(typingProvider, (_, __) {});
      Map<String, String>? names() => container.read(typingProvider)['c1'];

      server.push('userTyping', {'userId': mingId, 'displayName': '王小明', 'channelId': 'c1'});
      server.push('userTyping', {'userId': huaId, 'displayName': '李小華', 'channelId': 'c1'});
      await settle();
      expect(names()?.values, ['王小明', '李小華']);

      server.push('userStopTyping', {'userId': huaId, 'channelId': 'c1'});
      server.post('c1', '打完了');
      await settle();
      expect(names(), isEmpty);
    });
  });

  group('對訊息的操作', () {
    late ChatMessage message;
    setUp(() async {
      server.seed('c1', '內容');
      await start();
      view(channelKey('c1'));
      await settle();
      message = container.read(conversationProvider(channelKey('c1'))).messages.single;
    });

    ChatMessage current() => container.read(conversationProvider(channelKey('c1'))).messages.single;
    MessageActions actions() => container.read(messageActionsProvider);

    test('表情馬上出現；失敗會變回來並說得出原因', () async {
      final release = server.hold('addMessageReaction');
      final done = actions().toggleReaction(message, '👍');
      await settle();
      expect(current().reactions.single.emoji, '👍');
      release();
      await done;
      await settle();
      expect(current().reactions.single.emoji, '👍');

      server.failNext('removeMessageReaction');
      await expectLater(actions().toggleReaction(current(), '👍'), throwsA(anything));
      await settle();
      expect(current().reactions.single.emoji, '👍');
    });

    test('我的回應晚到時，別人剛按的表情還在', () async {
      final release = server.hold('addMessageReaction');
      final done = actions().toggleReaction(message, '👍');
      await settle();
      server.react(message.id, '🎉', by: huaId);
      await settle();
      release();
      await done;
      await settle();
      expect(current().reactions.map((r) => r.emoji), ['👍', '🎉']);
    });

    test('編輯、釘選、刪除：沒有即時事件也會更新', () async {
      server.connected = false;
      await actions().edit(message, '改過的');
      await settle();
      expect(current().content, '改過的');
      expect(current().editedAt, isNotNull);

      await actions().setPinned(current(), pinned: true);
      await settle();
      expect(current().pinned, isTrue);

      await actions().delete(current());
      await settle();
      expect(container.read(conversationProvider(channelKey('c1'))).messages, isEmpty);
    });
  });

  test('事件匯流：版本只算後端推來的，自己補發的不算', () {
    final container = chatContainer(server);
    final bus = container.read(chatEventBusProvider);
    expect(bus.versionOf('m'), 0);
    server.push('pinUpdated', {'channelId': 'c1', 'messageId': 'm', 'pinned': true});
    expect(bus.versionOf('m'), 1);
  });

  test('假的分頁：拖曳與通知的形狀', () {
    // 確認測試用的假物件跟介面一致，之後的畫面測試才可信。
    final got = <FileDrag>[];
    final cancel = page.onFileDrag(got.add);
    page.drag(FileDrag(position: Offset.zero, files: [PickedFile(name: 'a', bytes: Uint8List(0))]));
    cancel();
    page.drag(FileDrag.ended);
    expect(got, hasLength(1));
  });
}

class _OkOnly extends Fake implements ApiClient {
  @override
  Future<Map<String, dynamic>> removeChannelMember(String id, String userId) async => {'ok': true};
}
