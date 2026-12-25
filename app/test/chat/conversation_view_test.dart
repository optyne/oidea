import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/chat/presentation/widgets/conversation_view.dart';
import 'package:oidea/features/chat/state/conversation.dart';
import 'package:oidea/features/chat/state/reading.dart';

import '../support/chat_fakes.dart';
import '../support/chat_widget.dart';

void main() {
  final key = channelKey('c1');
  late FakeChatServer server;

  setUp(() => server = FakeChatServer()..addChannel('c1', name: '一般'));

  ConversationController controller(WidgetTester tester) =>
      containerOf(tester).read(conversationProvider(key).notifier);

  bool? atLatest(WidgetTester tester) => containerOf(tester).read(visibleConversationsProvider)[key];

  Rect view(WidgetTester tester) => tester.getRect(find.byType(ConversationView));
  double top(WidgetTester tester, String text) => tester.getTopLeft(find.text(text)).dy;

  bool isOnScreen(WidgetTester tester, String text) {
    final found = find.text(text);
    if (found.evaluate().isEmpty) return false;
    final rect = tester.getRect(found);
    final area = view(tester);
    return rect.bottom > area.top + 1 && rect.top < area.bottom - 1;
  }

  /// 往上看舊的（內容往下移）。
  Future<void> scrollUp(WidgetTester tester, double distance) async {
    await tester.drag(find.byType(ConversationView), Offset(0, distance));
    await settleChat(tester);
  }

  /// 目前畫面上最上面那一則的文字。
  String topmost(WidgetTester tester, int count) =>
      [for (var i = 1; i <= count; i++) '訊息 $i'].firstWhere((t) => isOnScreen(tester, t));

  testWidgets('打開時停在最新的一則', (tester) async {
    server.seedMany('c1', 60);
    await pumpChat(tester, server, ConversationView(conversation: key));
    expect(isOnScreen(tester, '訊息 60'), isTrue);
    expect(view(tester).bottom - tester.getBottomLeft(find.text('訊息 60')).dy, lessThan(20));
    expect(atLatest(tester), isTrue);
    expect(find.text('跳到最新'), findsNothing);
  });

  testWidgets('往上載入更早的訊息時，畫面停在原本那一則', (tester) async {
    server.seedMany('c1', 140);
    await pumpChat(tester, server, ConversationView(conversation: key));
    expect(server.count('getMessages'), 1);

    final release = server.hold('getMessages');
    while (server.count('getMessages') < 2) {
      await scrollUp(tester, 400);
    }
    final reading = topmost(tester, 140);
    final before = top(tester, reading);
    final loaded = controller(tester).state.messages.length;

    release();
    await settleChat(tester);
    expect(controller(tester).state.messages.length, greaterThan(loaded));
    expect(top(tester, reading), before);

    // 一路往上捲得到第一則，而且上面有開頭的說明，沒有多出來的空白。
    for (var i = 0; i < 60 && !isOnScreen(tester, '#一般 從這裡開始'); i++) {
      await scrollUp(tester, 500);
    }
    await scrollUp(tester, 500);
    expect(isOnScreen(tester, '#一般 從這裡開始'), isTrue);
    expect(isOnScreen(tester, '訊息 1'), isTrue);
    expect(top(tester, '#一般 從這裡開始') - view(tester).top, lessThan(40));
  });

  testWidgets('更早的訊息載入失敗時可以重試，不會一直自己打', (tester) async {
    server.seedMany('c1', 120);
    await pumpChat(tester, server, ConversationView(conversation: key));
    server.failNext('getMessages');
    for (var i = 0; i < 40 && find.text('更早的訊息載入失敗，再試一次').evaluate().isEmpty; i++) {
      await scrollUp(tester, 500);
    }
    final calls = server.count('getMessages');
    await scrollUp(tester, 100);
    expect(server.count('getMessages'), calls);

    await tester.tap(find.text('更早的訊息載入失敗，再試一次'));
    await settleChat(tester);
    expect(server.count('getMessages'), greaterThan(calls));
    expect(find.text('更早的訊息載入失敗，再試一次'), findsNothing);
  });

  testWidgets('停在最底下時跟著新訊息走', (tester) async {
    server.seedMany('c1', 40);
    await pumpChat(tester, server, ConversationView(conversation: key));
    for (var i = 1; i <= 3; i++) {
      server.post('c1', '剛發的 $i');
      await settleChat(tester);
      expect(isOnScreen(tester, '剛發的 $i'), isTrue);
    }
    expect(atLatest(tester), isTrue);
  });

  testWidgets('往上看舊訊息時，新訊息進來畫面不動，並出現「跳到最新」', (tester) async {
    server.seedMany('c1', 60);
    await pumpChat(tester, server, ConversationView(conversation: key));
    await scrollUp(tester, 900);
    expect(atLatest(tester), isFalse);
    expect(find.text('跳到最新'), findsOneWidget);

    final reading = topmost(tester, 60);
    final before = top(tester, reading);
    for (var i = 1; i <= 3; i++) {
      server.post('c1', '剛發的 $i');
      await settleChat(tester);
      expect(top(tester, reading), before, reason: '第 $i 則新訊息把畫面推走了');
    }
    expect(isOnScreen(tester, '剛發的 3'), isFalse);

    await tester.tap(find.text('3 則新訊息'));
    await settleChat(tester);
    expect(isOnScreen(tester, '剛發的 3'), isTrue);
    expect(find.text('跳到最新'), findsNothing);
    expect(atLatest(tester), isTrue);
  });

  testWidgets('自己捲回最底下之後，又會跟著新訊息走', (tester) async {
    server.seedMany('c1', 60);
    await pumpChat(tester, server, ConversationView(conversation: key));
    await scrollUp(tester, 900);
    server.post('c1', '剛發的 1');
    await settleChat(tester);
    for (var i = 0; i < 5; i++) {
      await scrollUp(tester, -500);
    }
    expect(isOnScreen(tester, '剛發的 1'), isTrue);
    expect(atLatest(tester), isTrue);

    final before = top(tester, '剛發的 1');
    server.post('c1', '剛發的 2');
    await settleChat(tester);
    expect(isOnScreen(tester, '剛發的 2'), isTrue);
    expect(top(tester, '剛發的 1'), lessThan(before));
    expect(view(tester).bottom - tester.getBottomLeft(find.text('剛發的 2')).dy, lessThan(20));
  });

  testWidgets('斷線期間的訊息補回來時，正在看舊訊息的畫面不動', (tester) async {
    server.seedMany('c1', 60);
    await pumpChat(tester, server, ConversationView(conversation: key));
    await scrollUp(tester, 700);
    final reading = topmost(tester, 60);
    final before = top(tester, reading);

    server.disconnect();
    server.post('c1', '斷線時發的');
    server.ready();
    await settleChat(tester);
    expect(top(tester, reading), before);
    await tester.tap(find.text('1 則新訊息'));
    await settleChat(tester);
    expect(isOnScreen(tester, '斷線時發的'), isTrue);
  });

  testWidgets('自己的訊息送失敗時，原因與重送按鈕看得到', (tester) async {
    server.seedMany('c1', 60);
    await pumpChat(tester, server, ConversationView(conversation: key));
    await scrollUp(tester, 700);
    server.failNext('createMessage');
    controller(tester).send(content: '我的訊息');
    await settleChat(tester);
    expect(isOnScreen(tester, '我的訊息'), isTrue);
    expect(isOnScreen(tester, '重送'), isTrue);

    // 沒送出去的留在最後面，別人的新訊息排在它前面，往上看的人不受影響。
    await scrollUp(tester, 700);
    final reading = topmost(tester, 60);
    final before = top(tester, reading);
    server.post('c1', '別人的');
    await settleChat(tester);
    expect(top(tester, reading), before);

    controller(tester).jumpToLatest();
    await settleChat(tester);
    await tester.tap(find.text('重送'));
    await settleChat(tester);
    expect(find.text('重送'), findsNothing);
    expect(find.text('我的訊息'), findsOneWidget);
    expect(isOnScreen(tester, '我的訊息'), isTrue);
  });

  testWidgets('跳到很舊的訊息：看得到、有標示、不會標成已讀，往下捲接得回最新', (tester) async {
    server.seedMany('c1', 300);
    final target = server.messages[99]['id'] as String;
    await pumpChat(tester, server, ConversationView(conversation: key));
    expect(server.count('markChannelRead'), 0, reason: '沒有主框架就沒有人標已讀');

    final jumped = controller(tester).jumpTo(target);
    await settleChat(tester);
    expect(await jumped, isNull);
    expect(isOnScreen(tester, '訊息 100'), isTrue);
    expect(isOnScreen(tester, '訊息 101'), isTrue, reason: '前後文都看得到');
    expect(atLatest(tester), isFalse);

    Color? background() {
      final tile = find.ancestor(of: find.text('訊息 100'), matching: find.byType(AnimatedContainer)).first;
      return (tester.widget<AnimatedContainer>(tile).decoration as BoxDecoration?)?.color;
    }

    final marked = background();
    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(milliseconds: 200));
    expect(background(), isNot(marked), reason: '標示過一下就退掉');

    for (var i = 0; i < 80 && !isOnScreen(tester, '訊息 300'); i++) {
      await scrollUp(tester, -500);
    }
    expect(isOnScreen(tester, '訊息 300'), isTrue);
    await scrollUp(tester, -500);
    expect(atLatest(tester), isTrue);
  });

  testWidgets('跳到第一則時上面沒有空白', (tester) async {
    server.seedMany('c1', 80);
    final first = server.messages.first['id'] as String;
    await pumpChat(tester, server, ConversationView(conversation: key));
    final jumped = controller(tester).jumpTo(first);
    await settleChat(tester);
    expect(await jumped, isNull);
    expect(isOnScreen(tester, '訊息 1'), isTrue);
    final intro = top(tester, '#一般 從這裡開始');
    expect(intro - view(tester).top, inInclusiveRange(0, 40));
    await scrollUp(tester, 500);
    expect(top(tester, '#一般 從這裡開始'), closeTo(intro, 1), reason: '再往上也捲不出空白');
  });

  testWidgets('打開時有未讀，畫出「新訊息」分隔線；自己發話後就拿掉', (tester) async {
    server.seedMany('c1', 5);
    server.channels['c1']!['lastReadAt'] = server.messages[2]['createdAt'];
    await pumpChat(tester, server, ConversationView(conversation: key));
    expect(find.text('新訊息'), findsOneWidget);
    expect(top(tester, '新訊息'), greaterThan(top(tester, '訊息 3')));
    expect(top(tester, '新訊息'), lessThan(top(tester, '訊息 4')));

    controller(tester).send(content: '收到');
    await settleChat(tester);
    expect(find.text('新訊息'), findsNothing);
  });

  testWidgets('人不在的時候來的新訊息，回來時看得出從哪裡開始', (tester) async {
    server.seedMany('c1', 3);
    server.channels['c1']!['lastReadAt'] = server.messages.last['createdAt'];
    final app = await pumpChat(tester, server, ConversationView(conversation: key));
    expect(find.text('新訊息'), findsNothing);
    server.post('c1', '在看的時候');
    await settleChat(tester);
    expect(find.text('新訊息'), findsNothing);

    app.page.setForeground(false);
    server.post('c1', '離開之後');
    await settleChat(tester);
    app.page.setForeground(true);
    await settleChat(tester);
    expect(top(tester, '新訊息'), greaterThan(top(tester, '在看的時候')));
    expect(top(tester, '新訊息'), lessThan(top(tester, '離開之後')));
  });

  testWidgets('被蓋住的對話不算在看', (tester) async {
    server.seedMany('c1', 3);
    await pumpChat(tester, server, ConversationView(conversation: key, visible: false));
    expect(atLatest(tester), isNull);
    expect(containerOf(tester).read(readingProvider), isEmpty);
  });

  testWidgets('訊息很少時：頻道靠下，討論串靠上', (tester) async {
    server.seedMany('c1', 2);
    final parent = server.messages.first['id'] as String;
    server.seed('c1', '回覆一', parentId: parent);
    await pumpChat(tester, server, ConversationView(conversation: key));
    expect(view(tester).bottom - tester.getBottomLeft(find.text('訊息 2')).dy, lessThan(20));

    await pumpChat(tester, server, ConversationView(key: UniqueKey(), conversation: (channelId: 'c1', threadId: parent)));
    expect(top(tester, '訊息 1') - view(tester).top, lessThan(50));
    expect(find.text('1 則回覆'), findsOneWidget);
    expect(top(tester, '回覆一'), greaterThan(top(tester, '1 則回覆')));
  });

  testWidgets('載入失敗說明原因，可以再試', (tester) async {
    server.seedMany('c1', 2);
    server.failNext('getMessages');
    await pumpChat(tester, server, ConversationView(conversation: key));
    expect(find.text('重試'), findsOneWidget);
    await tester.tap(find.text('重試'));
    await settleChat(tester);
    expect(find.text('訊息 2'), findsOneWidget);
  });

  testWidgets('同一個人連續發的訊息收在一起，換人、隔太久、隔天就分開', (tester) async {
    server.seed('c1', '早');
    server.seed('c1', '在嗎');
    server.seed('c1', '我在', from: huaId);
    server.now = server.now.add(const Duration(minutes: 30));
    server.seed('c1', '過了半小時', from: huaId);
    server.now = server.now.add(const Duration(days: 1));
    server.seed('c1', '隔天', from: huaId);
    await pumpChat(tester, server, ConversationView(conversation: key));
    expect(find.text('王小明'), findsOneWidget);
    expect(find.text('李小華'), findsNWidgets(3));
  });
}
