import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/chat/models/chat_models.dart';
import 'package:oidea/features/chat/state/conversation.dart';

import '../support/chat_fakes.dart';

void main() {
  late FakeChatServer server;
  late ProviderContainer container;

  setUp(() {
    server = FakeChatServer()..addChannel('c1', name: '業務');
    container = chatContainer(server);
  });

  ConversationController open(ConversationKey key) {
    container.listen(conversationProvider(key), (_, __) {});
    return container.read(conversationProvider(key).notifier)..attach();
  }

  ConversationState read(ConversationKey key) => container.read(conversationProvider(key));
  List<String?> texts(ConversationKey key) => read(key).timeline.map((m) => m.content).toList();
  final c1 = channelKey('c1');

  group('先顯示、再確認', () {
    test('按下送出就看得到，確認後還是同一則', () async {
      final c = open(c1);
      await settle();
      final release = server.hold('createMessage');

      c.send(content: '早安');
      expect(texts(c1), ['早安']);
      expect(read(c1).timeline.single.status, SendStatus.sending);

      release();
      await settle();
      expect(texts(c1), ['早安']);
      expect(read(c1).timeline.single.status, SendStatus.sent);
      expect(read(c1).outbox, isEmpty);
    });

    test('事件比 REST 回應先到：只有一則', () async {
      final c = open(c1);
      await settle();
      final release = server.hold('createMessage');
      c.send(content: '早安');
      await settle(); // 後端已收到並推了事件，回應還在路上
      expect(texts(c1), ['早安']);
      expect(read(c1).outbox, isEmpty, reason: '事件帶著同一個 clientId，已經確認了');

      release();
      await settle();
      expect(texts(c1), ['早安']);
    });

    test('REST 回應比事件先到：只有一則', () async {
      final c = open(c1);
      await settle();
      server.pushOwnMessages = false;
      c.send(content: '早安');
      await settle();
      expect(texts(c1), ['早安']);
      expect(read(c1).timeline.single.status, SendStatus.sent);

      server.push('newMessage', server.dto(server.messages.last)); // 事件晚到
      await settle();
      expect(texts(c1), ['早安']);
    });

    test('連送三則：照按的順序送，前一則還沒回來就不送下一則', () async {
      final c = open(c1);
      await settle();
      final release = server.hold('createMessage');
      c
        ..send(content: '一')
        ..send(content: '二')
        ..send(content: '三');
      await settle();
      expect(server.count('createMessage'), 1);
      expect(texts(c1), ['一', '二', '三']);

      release();
      await settle();
      expect(server.messages.map((m) => m['content']), ['一', '二', '三']);
      expect(texts(c1), ['一', '二', '三']);
    });

    test('失敗留在畫面上；重送用同一個編號，後端其實收過也只有一則', () async {
      final c = open(c1);
      await settle();
      server
        ..pushOwnMessages = false
        ..failNext('createMessage');
      c.send(content: '早安');
      await settle();
      final failed = read(c1).timeline.single;
      expect(failed.status, SendStatus.failed);
      expect(failed.sendError, '連不上伺服器，請檢查網路');

      // 第一次其實送到了，只是回應掉了
      server.seed('c1', '早安', from: meId, clientId: failed.clientId);
      c.resend(failed.clientId!);
      expect(read(c1).timeline.single.status, SendStatus.sending);
      await settle();
      expect(texts(c1), ['早安']);
      expect(read(c1).timeline.single.status, SendStatus.sent);
      expect(server.messages, hasLength(1));
    });

    test('失敗的可以刪掉；一則失敗不影響後面的', () async {
      final c = open(c1);
      await settle();
      server.failNext('createMessage');
      c
        ..send(content: '壞的')
        ..send(content: '好的');
      await settle();
      expect(texts(c1), ['好的', '壞的'], reason: '沒送到的排在最後');

      c.discard(read(c1).outbox.single.clientId!);
      expect(texts(c1), ['好的']);
    });

    test('回應逾時但訊息其實有到：事件來了就算送達', () async {
      final c = open(c1);
      await settle();
      server.failNext('createMessage');
      c.send(content: '早安');
      await settle();
      final clientId = read(c1).outbox.single.clientId!;

      final late = server.seed('c1', '早安', from: meId, clientId: clientId);
      server.push('newMessage', server.dto(late));
      await settle();
      expect(texts(c1), ['早安']);
      expect(read(c1).outbox, isEmpty);
    });

    test('別人用了一樣的編號，不會把我的訊息當成已送達', () async {
      final c = open(c1);
      await settle();
      server.failNext('createMessage');
      c.send(content: '我的');
      await settle();
      final clientId = read(c1).outbox.single.clientId!;

      server.push('newMessage', server.dto(server.seed('c1', '別人的', from: mingId, clientId: clientId)));
      await settle();
      expect(texts(c1), ['別人的', '我的']);
    });
  });

  group('載入期間的事件', () {
    test('第一頁還在路上時收到的新訊息不會不見', () async {
      server.seedMany('c1', 2);
      final release = server.hold('getMessages');
      open(c1);
      await settle();
      server.post('c1', '剛剛發的');
      await settle();
      expect(read(c1).loaded, isFalse);

      release();
      await settle();
      expect(texts(c1), ['訊息 1', '訊息 2', '剛剛發的']);
    });

    test('舊的回應晚到，不會把刪掉的訊息和新的表情蓋回去', () async {
      server.seedMany('c1', 3);
      open(c1);
      await settle();
      final ids = read(c1).messages.map((m) => m.id).toList();

      final release = server.hold('getMessages');
      server.ready(); // 重抓：回應的內容是「現在」的樣子
      await settle();
      server
        ..remove(ids[0])
        ..react(ids[1], '👍');
      await settle();
      release(); // 舊的樣子這時才送到
      await settle();

      expect(texts(c1), ['訊息 2', '訊息 3']);
      expect(read(c1).messages.first.reactions.single.emoji, '👍');
    });

    test('載入失敗說得出原因，可以重試', () async {
      server.failNext('getMessages', httpError(500, {'message': 'Internal server error'}));
      final c = open(c1);
      await settle();
      expect(read(c1).loaded, isFalse);
      expect(read(c1).error, '伺服器暫時無法處理，請稍後再試');

      server.seedMany('c1', 1);
      c.retry();
      expect(read(c1).error, isNull);
      await settle();
      expect(texts(c1), ['訊息 1']);
    });

    test('沒有權限：說明原因，不再一直試', () async {
      server.failNext('getMessages', httpError(403, {'message': 'Forbidden'}));
      open(c1);
      await settle();
      expect(read(c1).unavailable, isTrue);
      expect(read(c1).error, isNotNull);
    });
  });

  group('斷線重連', () {
    test('中斷期間別人發的補得回來，順序正確', () async {
      server.seedMany('c1', 2);
      final c = open(c1);
      await settle();
      server.disconnect();
      server
        ..post('c1', '斷線時 A')
        ..post('c1', '斷線時 B');
      await settle();
      expect(texts(c1), ['訊息 1', '訊息 2']);

      server.failNext('createMessage');
      c.send(content: '我也剛好在打字');
      await settle();

      server.ready();
      await settle();
      expect(texts(c1), ['訊息 1', '訊息 2', '斷線時 A', '斷線時 B', '我也剛好在打字']);
    });

    test('沒收到 ready 之前不重抓；沒有在看的頻道等打開才抓', () async {
      server.seedMany('c1', 1);
      final c = open(c1);
      await settle();
      expect(server.count('getMessages'), 1);
      server.disconnect();
      await settle();
      expect(server.count('getMessages'), 1);

      c.detach();
      server.post('c1', '沒在看時');
      server.ready();
      await settle();
      expect(server.count('getMessages'), 1);

      c.attach();
      expect(texts(c1), ['訊息 1'], reason: '先看得到原本的內容，不會先變空白');
      await settle();
      expect(texts(c1), ['訊息 1', '沒在看時']);
    });

    test('重連後重抓失敗：內容留著，之後自己再試', () async {
      server.seedMany('c1', 1);
      open(c1);
      await settle();
      server.disconnect();
      server.post('c1', '斷線時');
      server
        ..failNext('getMessages')
        ..ready();
      await settle();
      expect(texts(c1), ['訊息 1']);
      expect(read(c1).error, isNull);

      await Future<void>.delayed(const Duration(milliseconds: 2100));
      await settle();
      expect(texts(c1), ['訊息 1', '斷線時']);
    });

    test('正在往上看舊訊息：接得上就接在後面，畫面上的一則都不少', () async {
      server.seedMany('c1', 120);
      final c = open(c1);
      await settle();
      await c.loadOlder();
      expect(read(c1).messages, hasLength(100));
      final before = read(c1).messages.map((m) => m.id).toList();
      c.atBottom = false;

      server.disconnect();
      server.post('c1', '斷線時');
      server.ready();
      await settle();

      final after = read(c1).messages.map((m) => m.id).toList();
      expect(after.take(100), before);
      expect(after, hasLength(101));
      expect(read(c1).hasNewer, isFalse);
    });

    test('正在往上看、中斷期間訊息多到接不上：不硬接，改給「跳到最新」', () async {
      server.seedMany('c1', 60);
      final c = open(c1);
      await settle();
      c.atBottom = false;
      final before = texts(c1);

      server.disconnect();
      server.seedMany('c1', 150, prefix: '新的');
      server.ready();
      await settle();
      expect(texts(c1), before);
      expect(read(c1).hasNewer, isTrue);

      c.jumpToLatest();
      await settle();
      expect(texts(c1).last, '新的 150');
      expect(read(c1).hasNewer, isFalse);
      expect(c.takeScroll()?.messageId, isNull);
    });
  });

  group('往前載入', () {
    test('接在前面，直到最早的一則', () async {
      server.seedMany('c1', 120);
      final c = open(c1);
      await settle();
      expect(texts(c1).first, '訊息 71');
      expect(read(c1).hasOlder, isTrue);

      await c.loadOlder();
      expect(texts(c1).first, '訊息 21');
      await c.loadOlder();
      expect(texts(c1).first, '訊息 1');
      expect(texts(c1), hasLength(120));
      expect(read(c1).hasOlder, isFalse);

      final calls = server.count('getMessages');
      await c.loadOlder();
      expect(server.count('getMessages'), calls, reason: '到頭了就不再抓');
    });

    test('失敗會標出來，可以再試；同時只抓一次', () async {
      server.seedMany('c1', 60);
      final c = open(c1);
      await settle();
      server.failNext('getMessages');
      await c.loadOlder();
      expect(read(c1).olderFailed, isTrue);
      expect(read(c1).loadingOlder, isFalse);

      final calls = server.count('getMessages');
      await Future.wait([c.loadOlder(), c.loadOlder()]);
      expect(server.count('getMessages'), calls + 1);
      expect(texts(c1), hasLength(60));
      expect(read(c1).olderFailed, isFalse);
    });

    test('抓的途中整段換掉了，晚到的那頁不會接成有缺口的內容', () async {
      server.seedMany('c1', 200);
      final c = open(c1);
      await settle();
      final release = server.hold('getMessages');
      final older = c.loadOlder();
      await c.jumpTo(server.messages[20]['id'] as String);
      final after = texts(c1);

      release();
      await older;
      expect(texts(c1), after);
    });
  });

  group('跳到某一則', () {
    test('很舊的訊息：載入前後一段並要求捲過去', () async {
      server.seedMany('c1', 300);
      final c = open(c1);
      await settle();
      final target = server.messages[99]; // 訊息 100
      expect(await c.jumpTo(target['id'] as String), isNull);
      expect(texts(c1), contains('訊息 100'));
      expect(read(c1).hasOlder, isTrue);
      expect(read(c1).hasNewer, isTrue);
      expect(c.takeScroll()?.messageId, target['id']);
      expect(c.takeScroll(), isNull, reason: '同一個要求只處理一次');
    });

    test('已經在畫面上的不重抓', () async {
      server.seedMany('c1', 10);
      final c = open(c1);
      await settle();
      final calls = server.count('getMessages');
      await c.jumpTo(server.messages[2]['id'] as String);
      expect(server.count('getMessages'), calls);
      expect(c.takeScroll()?.messageId, server.messages[2]['id']);
    });

    test('看舊訊息時收到新訊息不硬接；往下捲會一路接到最新，之後即時訊息照常', () async {
      server.seedMany('c1', 120);
      final c = open(c1);
      await settle();
      await c.jumpTo(server.messages[10]['id'] as String);
      server.post('c1', '新來的');
      await settle();
      expect(texts(c1), isNot(contains('新來的')));

      for (var i = 0; i < 10 && read(c1).hasNewer; i++) {
        await c.loadNewer();
      }
      expect(read(c1).hasNewer, isFalse);
      expect(texts(c1).last, '新來的');
      expect(texts(c1), hasLength(121), reason: '中間沒有缺口也沒有重複');

      server.post('c1', '再一則');
      await settle();
      expect(texts(c1).last, '再一則');
    });

    test('找不到就說原因，原本的內容不動', () async {
      server.seedMany('c1', 3);
      final c = open(c1);
      await settle();
      expect(await c.jumpTo('nope'), '找不到這則訊息，可能已經被刪除');
      expect(texts(c1), ['訊息 1', '訊息 2', '訊息 3']);

      server.failNext('getMessages');
      expect(await c.jumpTo('nope'), '連不上伺服器，請檢查網路');
    });

    test('還沒載入就要求跳轉：不會先載最新一頁把目標蓋掉', () async {
      server.seedMany('c1', 200);
      final c = open(c1); // 打開就會抓最新一頁
      final jump = c.jumpTo(server.messages[5]['id'] as String);
      await settle();
      expect(await jump, isNull);
      expect(texts(c1), contains('訊息 6'));
      expect(texts(c1), isNot(contains('訊息 200')));
    });

    test('跳轉途中剛好重連：目標還在，也不會漏抓', () async {
      server.seedMany('c1', 30);
      final c = open(c1);
      await settle();
      server.seedMany('c1', 200, prefix: '後來');
      c.atBottom = false;
      final release = server.hold('getMessages');
      final jump = c.jumpTo(server.messages[100]['id'] as String);
      server.ready();
      await settle();
      release();
      expect(await jump, isNull);
      await settle();
      expect(texts(c1), contains(server.messages[100]['content']));
    });

    test('在舊訊息那一段發言：換回最新的一段再顯示', () async {
      server.seedMany('c1', 200);
      final c = open(c1);
      await settle();
      await c.jumpTo(server.messages[5]['id'] as String);
      c.takeScroll();
      c.send(content: '我的新訊息');
      await settle();
      expect(texts(c1).last, '我的新訊息');
      expect(texts(c1)[texts(c1).length - 2], '訊息 200');
      expect(read(c1).hasNewer, isFalse);
    });

    test('停在舊訊息就離開：下次打開從最新的開始', () async {
      server.seedMany('c1', 200);
      final c = open(c1);
      await settle();
      await c.jumpTo(server.messages[5]['id'] as String);
      c
        ..detach()
        ..attach();
      await settle();
      expect(texts(c1).last, '訊息 200');
    });
  });

  group('討論串', () {
    test('載入主訊息與回覆；頻道裡不出現回覆，只更新回覆數', () async {
      final main = server.seed('c1', '主訊息');
      final id = main['id'] as String;
      server.seed('c1', '回覆 1', parentId: id);
      final thread = (channelId: 'c1', threadId: id);
      open(c1);
      final t = open(thread);
      await settle();
      expect(read(thread).parent?.content, '主訊息');
      expect(texts(thread), ['回覆 1']);
      expect(texts(c1), ['主訊息']);
      expect(read(c1).messages.single.replyCount, 1);

      server.post('c1', '回覆 2', parentId: id);
      t.send(content: '我的回覆');
      await settle();
      expect(texts(thread), ['回覆 1', '回覆 2', '我的回覆']);
      expect(texts(c1), ['主訊息']);
      expect(read(c1).messages.single.replyCount, 3);
      expect(read(thread).parent?.replyCount, 3);
    });

    test('很長的討論串：往前翻到目標那一則', () async {
      final id = server.seed('c1', '主訊息')['id'] as String;
      server.seedMany('c1', 350, prefix: '回覆', parentId: id);
      final thread = (channelId: 'c1', threadId: id);
      final t = open(thread);
      final target = server.messages.firstWhere((m) => m['content'] == '回覆 20');
      expect(await t.jumpTo(target['id'] as String), isNull);
      expect(texts(thread).last, '回覆 350');
      expect(texts(thread), contains('回覆 20'));
      expect(t.takeScroll()?.messageId, target['id']);
    });

    test('主訊息刪掉但還有回覆：留空殼；回覆刪掉就消失', () async {
      final id = server.seed('c1', '主訊息')['id'] as String;
      final reply = server.seed('c1', '回覆 1', parentId: id)['id'] as String;
      server.seed('c1', '回覆 2', parentId: id);
      final thread = (channelId: 'c1', threadId: id);
      open(c1);
      open(thread);
      await settle();

      server.remove(id);
      await settle();
      expect(read(c1).messages.single.isDeleted, isTrue);
      expect(read(c1).messages.single.content, isNull);
      expect(read(thread).parent?.isDeleted, isTrue);

      server.remove(reply);
      await settle();
      expect(texts(thread), ['回覆 2']);
      expect(read(c1).messages.single.replyCount, 1);
    });
  });

  test('切換頻道很快：前一個頻道的回應只寫進自己那一份', () async {
    server
      ..addChannel('c2', name: '設計')
      ..seed('c1', '業務的訊息')
      ..seed('c2', '設計的訊息');
    final releaseFirst = server.hold('getMessages');
    final a = open(c1);
    a.detach();
    open(channelKey('c2'));
    await settle();
    expect(texts(channelKey('c2')), ['設計的訊息']);

    releaseFirst();
    await settle();
    expect(texts(channelKey('c2')), ['設計的訊息']);
    expect(texts(c1), ['業務的訊息']);
  });

  test('被移出頻道：手上的內容清掉', () async {
    server.seedMany('c1', 3);
    open(c1);
    await settle();
    server.push('channelRemoved', {'channelId': 'c1', 'reason': 'removed'});
    await settle();
    expect(read(c1).messages, isEmpty);
    expect(read(c1).loaded, isFalse);
  });
}
