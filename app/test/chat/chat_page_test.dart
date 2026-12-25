import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/chat/platform/page_host.dart';
import 'package:oidea/features/chat/presentation/widgets/channel_sidebar.dart';
import 'package:oidea/features/chat/presentation/widgets/conversation_view.dart';
import 'package:oidea/features/chat/presentation/widgets/message_composer.dart';
import 'package:oidea/features/chat/presentation/widgets/message_tile.dart';
import 'package:oidea/features/chat/state/conversation.dart';

import '../support/chat_fakes.dart';
import '../support/chat_widget.dart';
import '../support/running_app.dart';

const phone = Size(390, 780);

/// 側欄之外剩 760 寬：列表與對話並排，討論串蓋住對話。
const medium = Size(1000, 800);

void main() {
  late FakeChatServer server;

  setUp(() {
    server = FakeChatServer()
      ..addChannel('all', name: '全公司', isDefault: true)
      ..addChannel('design', name: '設計')
      ..addChannel('sales', name: '業務')
      ..seed('all', '大家早')
      ..seed('design', '設計稿好了')
      ..seed('sales', '客戶回信了');
  });

  Finder row(String name) => find.descendant(of: find.byType(ChannelSidebar), matching: find.text(name));

  Finder view(ConversationKey key) => find.byWidgetPredicate((w) => w is ConversationView && w.conversation == key);

  Finder input(ConversationKey key) => find.descendant(
        of: find.byWidgetPredicate((w) => w is MessageComposer && w.conversation == key),
        matching: find.byType(EditableText),
      );

  String typed(WidgetTester tester, ConversationKey key) => tester.widget<EditableText>(input(key)).controller.text;

  ConversationKey thread(String channelId, String threadId) => (channelId: channelId, threadId: threadId);

  /// 標示起來的那一則。
  Finder highlighted(String text) => find.ancestor(
        of: find.text(text),
        matching: find.byWidgetPredicate((w) => w is MessageTile && w.highlighted),
      );

  /// 在對話的可見範圍內。
  bool isOnScreen(WidgetTester tester, String text, ConversationKey key) {
    final found = find.descendant(of: view(key), matching: find.text(text));
    if (found.evaluate().isEmpty) return false;
    final area = tester.getRect(view(key));
    final rect = tester.getRect(found);
    return rect.top >= area.top - 1 && rect.bottom <= area.bottom + 1;
  }

  group('進聊天時', () {
    testWidgets('直接打開上次看的頻道', (tester) async {
      final app = await runOidea(tester, server, saved: {'chat.lastChannel.w1': 'design'});
      expect(app.location, '/chat/channel/design');
      expect(find.text('設計稿好了'), findsOneWidget);
    });

    testWidgets('沒有看過任何頻道，就開全公司', (tester) async {
      final app = await runOidea(tester, server);
      expect(app.location, '/chat/channel/all');
      expect(find.text('大家早'), findsOneWidget);
    });

    testWidgets('上次的頻道已經不能看了，就開全公司', (tester) async {
      server.addChannel('secret', name: '機密', type: 'private', members: {mingId});
      final app = await runOidea(tester, server, saved: {'chat.lastChannel.w1': 'secret'});
      expect(app.location, '/chat/channel/all');
    });

    testWidgets('記得換過去的那個頻道', (tester) async {
      final app = await runOidea(tester, server);
      await app.tap(row('業務'));
      await app.go('/projects');
      await app.go('/chat');
      expect(app.location, '/chat/channel/sales');
    });

    testWidgets('一個頻道都沒有時，列表還是可以用', (tester) async {
      server.channels.clear();
      final app = await runOidea(tester, server);
      expect(app.location, '/chat');
      expect(find.text('瀏覽頻道'), findsOneWidget);
      expect(find.text('找同事聊聊'), findsOneWidget);
    });
  });

  group('瀏覽頻道', () {
    testWidgets('打開時重抓：別人剛建的看得到，剛刪的不見了', (tester) async {
      final app = await runOidea(tester, server);
      // 沒加入的公開頻道收不到新增、刪除的事件。
      server.addChannel('lunch', name: '午餐團', members: {mingId});
      server.channels.remove('sales');
      await app.settle();
      final calls = server.count('getChannels');

      await app.tap(find.text('瀏覽頻道'));
      expect(server.count('getChannels'), calls + 1);
      final dialog = find.byType(Dialog);
      expect(find.descendant(of: dialog, matching: find.text('#午餐團')), findsOneWidget);
      expect(find.descendant(of: dialog, matching: find.text('#業務')), findsNothing);
      expect(find.byType(LinearProgressIndicator), findsNothing);
    });
  });

  group('換頻道', () {
    testWidgets('左邊的列表不重建，捲到的位置還在', (tester) async {
      for (var i = 1; i <= 40; i++) {
        server.addChannel('c$i', name: '專案 ${i.toString().padLeft(2, '0')}');
      }
      final app = await runOidea(tester, server);
      final list = find.descendant(of: find.byType(ChannelSidebar), matching: find.byType(Scrollable)).first;
      await tester.drag(list, const Offset(0, -500));
      await settleChat(tester);
      final scroll = tester.state<ScrollableState>(list);
      final offset = scroll.position.pixels;
      expect(offset, greaterThan(300));

      await app.tap(row('專案 25'));
      expect(app.location, '/chat/channel/c25');
      expect(tester.state<ScrollableState>(list), same(scroll));
      expect(scroll.position.pixels, offset);
    });

    testWidgets('沒送出的草稿各自保留', (tester) async {
      final app = await runOidea(tester, server);
      await tester.enterText(input(channelKey('all')), '全公司打到一半');
      await app.tap(row('設計'));
      expect(typed(tester, channelKey('design')), '');
      await tester.enterText(input(channelKey('design')), '設計打到一半');
      await app.tap(row('全公司'));
      expect(typed(tester, channelKey('all')), '全公司打到一半');
      await app.go('/projects');
      await app.go('/chat/channel/design');
      expect(typed(tester, channelKey('design')), '設計打到一半');
    });

    testWidgets('換得很快：前一個頻道的回應晚到，不會跑進現在的頻道', (tester) async {
      final app = await runOidea(tester, server);
      final release = server.hold('getMessages');
      await app.tap(row('設計'));
      await app.tap(row('業務'));
      expect(find.text('客戶回信了'), findsOneWidget);

      release();
      await settleChat(tester);
      expect(find.text('客戶回信了'), findsOneWidget);
      expect(find.text('設計稿好了'), findsNothing);

      await app.tap(row('設計'));
      expect(find.text('設計稿好了'), findsOneWidget);
      expect(find.text('客戶回信了'), findsNothing);
    });

    testWidgets('再點一次「通訊」，對話留在原地，不會閃一下空白', (tester) async {
      final app = await runOidea(tester, server, location: '/chat/channel/design');
      final before = tester.state(view(channelKey('design')));
      await tester.tap(find.text('通訊').first);
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 10));
        expect(find.text('設計稿好了'), findsOneWidget, reason: '第 $i 格不見了');
      }
      expect(app.location, '/chat/channel/design');
      expect(tester.state(view(channelKey('design'))), same(before));
    });
  });

  group('被移出頻道', () {
    testWidgets('寬螢幕：列表拿掉它，中間說明原因，選別的頻道就收起來', (tester) async {
      server.addChannel('secret', name: '機密', type: 'private');
      final app = await runOidea(tester, server, location: '/chat/channel/secret');
      expect(input(channelKey('secret')), findsOneWidget);

      server.push('channelRemoved', {'channelId': 'secret', 'reason': 'removed'});
      await app.settle();
      expect(app.location, '/chat');
      expect(row('機密'), findsNothing);
      expect(find.text('你已被移出#機密'), findsOneWidget);
      expect(find.byType(MessageComposer), findsNothing);

      await app.tap(row('設計'));
      expect(find.text('你已被移出#機密'), findsNothing);
      expect(find.text('設計稿好了'), findsOneWidget);
    });

    testWidgets('手機：回到列表，上面說明原因，看過可以收掉', (tester) async {
      server.addChannel('secret', name: '機密', type: 'private');
      final app = await runOidea(tester, server, size: phone, location: '/chat/channel/secret');
      server.push('channelRemoved', {'channelId': 'secret', 'reason': 'deleted'});
      await app.settle();
      expect(app.location, '/chat');
      expect(row('全公司'), findsOneWidget);
      expect(find.text('#機密 已經被刪除'), findsOneWidget);
      await app.tap(find.byTooltip('知道了'));
      expect(find.text('#機密 已經被刪除'), findsNothing);
    });

    testWidgets('被移出的不是正在看的那個，不打擾', (tester) async {
      server.addChannel('secret', name: '機密', type: 'private');
      final app = await runOidea(tester, server, location: '/chat/channel/design');
      server.push('channelRemoved', {'channelId': 'secret', 'reason': 'removed'});
      await app.settle();
      expect(app.location, '/chat/channel/design');
      expect(row('機密'), findsNothing);
      expect(find.textContaining('被移出'), findsNothing);
    });
  });

  group('還沒加入的公開頻道', () {
    testWidgets('可以先看，不能發言；加入之後就可以', (tester) async {
      server
        ..addChannel('ops', name: '維運', members: {mingId})
        ..seed('ops', '今晚更新');
      final app = await runOidea(tester, server, location: '/chat/channel/ops');
      expect(find.text('今晚更新'), findsOneWidget);
      expect(row('維運'), findsOneWidget);
      expect(find.byType(MessageComposer), findsNothing);

      await app.tap(find.widgetWithText(FilledButton, '加入頻道'));
      expect(server.calls, contains('joinChannel ops'));
      expect(input(channelKey('ops')), findsOneWidget);
    });

    testWidgets('看不到的頻道說明原因，不會一直轉圈', (tester) async {
      await runOidea(tester, server, location: '/chat/channel/gone');
      expect(find.text('看不到這個頻道'), findsOneWidget);
      expect(find.byType(MessageComposer), findsNothing);
    });
  });

  group('討論串', () {
    late String parent;

    setUp(() {
      parent = server.seed('design', '首頁要不要改')['id'] as String;
      server.seed('design', '我覺得可以', parentId: parent);
    });

    testWidgets('寬螢幕開在右邊，頻道照樣看得到；關掉回到頻道', (tester) async {
      final app = await runOidea(tester, server, location: '/chat/channel/design');
      await app.tap(find.text('1 則回覆'));
      expect(app.location, '/chat/channel/design?thread=$parent');
      expect(isOnScreen(tester, '我覺得可以', thread('design', parent)), isTrue);
      expect(isOnScreen(tester, '設計稿好了', channelKey('design')), isTrue);
      final channel = tester.getRect(view(channelKey('design')));
      final panel = tester.getRect(view(thread('design', parent)));
      expect(panel.left, greaterThanOrEqualTo(channel.right));

      await app.tap(find.byTooltip('關閉討論串'));
      expect(app.location, '/chat/channel/design');
      expect(find.text('我覺得可以'), findsNothing);
    });

    testWidgets('中等寬度蓋住對話，左邊的列表還在；返回就看到原本的對話', (tester) async {
      final app = await runOidea(
        tester,
        server,
        size: medium,
        location: '/chat/channel/design?thread=$parent',
      );
      expect(isOnScreen(tester, '我覺得可以', thread('design', parent)), isTrue);
      expect(find.text('設計稿好了').hitTestable(), findsNothing);
      expect(row('業務').hitTestable(), findsOneWidget);
      await app.tap(find.byTooltip('回到#設計'));
      expect(find.text('設計稿好了').hitTestable(), findsOneWidget);
    });

    testWidgets('開著時離開聊天，回來一則都沒少', (tester) async {
      final app = await runOidea(tester, server, location: '/chat/channel/design?thread=$parent');
      await app.go('/projects');
      server
        ..post('design', '離開時頻道的新訊息')
        ..post('design', '離開時的新回覆', parentId: parent);
      await settleChat(tester);
      await app.go('/chat/channel/design?thread=$parent');
      expect(find.text('離開時頻道的新訊息'), findsOneWidget);
      expect(find.text('離開時的新回覆'), findsOneWidget);
    });

    testWidgets('頻道與討論串的草稿分開', (tester) async {
      await runOidea(tester, server, location: '/chat/channel/design?thread=$parent');
      await tester.enterText(input(channelKey('design')), '講給大家');
      await tester.enterText(input(thread('design', parent)), '只回這串');
      expect(typed(tester, channelKey('design')), '講給大家');
      expect(typed(tester, thread('design', parent)), '只回這串');
    });
  });

  group('跳到某一則', () {
    testWidgets('從通知到很舊的訊息：看得到、有標示，網址收乾淨，同一則可以再點', (tester) async {
      server.seedMany('design', 30, prefix: '更早的');
      final old = server.seed('design', '@[陳我]($meId) 這個麻煩你');
      server
        ..seedMany('design', 160)
        ..notifyMention(old);
      final app = await runOidea(tester, server);

      for (var round = 1; round <= 2; round++) {
        await app.go('/notifications');
        await app.settle();
        await app.tap(find.textContaining('提到你'));
        await app.settle();
        expect(app.location, '/chat/channel/design', reason: '第 $round 次');
        expect(isOnScreen(tester, '@陳我 這個麻煩你', channelKey('design')), isTrue, reason: '第 $round 次');
        expect(highlighted('@陳我 這個麻煩你'), findsOneWidget, reason: '第 $round 次');
      }
      expect(server.calls, contains('markNotificationRead n1'));
    });

    testWidgets('從通知到討論串裡很舊的回覆', (tester) async {
      final parent = server.seed('design', '長討論')['id'] as String;
      server.seedMany('design', 20, prefix: '前面的回覆', parentId: parent);
      final reply = server.seed('design', '@[陳我]($meId) 看一下', parentId: parent);
      server
        ..seedMany('design', 150, prefix: '後面的回覆', parentId: parent)
        ..notifyMention(reply);
      final app = await runOidea(tester, server, location: '/notifications');
      await app.settle();
      await app.tap(find.textContaining('提到你'));
      await app.settle();
      await app.settle();
      expect(app.location, '/chat/channel/design?thread=$parent');
      expect(isOnScreen(tester, '@陳我 看一下', thread('design', parent)), isTrue);
      expect(highlighted('@陳我 看一下'), findsOneWidget);
    });

    testWidgets('搜尋到私訊裡的訊息：看得出是跟誰的私訊', (tester) async {
      server
        ..addChannel('dm1', name: 'dm:1', type: 'dm', members: {meId, mingId})
        ..seed('dm1', '報價單私下給你');
      final app = await runOidea(tester, server);
      await app.tap(find.text('搜尋'));
      await app.settle();
      await tester.enterText(find.widgetWithText(TextField, '搜尋訊息、任務、筆記、檔案'), '報價單');
      await tester.pump(const Duration(milliseconds: 400));
      await settleChat(tester);
      expect(find.textContaining('私訊 · 王小明'), findsOneWidget);
    });

    testWidgets('搜尋到只剩自己的私訊：只寫「私訊」，不重複', (tester) async {
      server
        ..addChannel('dm0', name: 'dm:0', type: 'dm', members: {meId})
        ..seed('dm0', '報價單備忘', from: meId);
      final app = await runOidea(tester, server);
      await app.tap(find.text('搜尋'));
      await app.settle();
      await tester.enterText(find.widgetWithText(TextField, '搜尋訊息、任務、筆記、檔案'), '報價單');
      await tester.pump(const Duration(milliseconds: 400));
      await settleChat(tester);
      expect(find.textContaining('私訊 · 私訊'), findsNothing);
      expect(find.textContaining(RegExp(r'^私訊 · ')), findsOneWidget, reason: '「私訊 · 時間」');
    });

    testWidgets('從全站搜尋到訊息', (tester) async {
      server
        ..seed('sales', '報價單第三版')
        ..seedMany('sales', 120);
      final app = await runOidea(tester, server);
      await app.tap(find.text('搜尋'));
      await app.settle();
      await tester.enterText(find.widgetWithText(TextField, '搜尋訊息、任務、筆記、檔案'), '報價單');
      await tester.pump(const Duration(milliseconds: 400));
      await settleChat(tester);
      await app.tap(find.textContaining('#業務'));
      await app.settle();
      expect(app.location, '/chat/channel/sales');
      expect(isOnScreen(tester, '報價單第三版', channelKey('sales')), isTrue);
      expect(highlighted('報價單第三版'), findsOneWidget);
    });

    testWidgets('直接打開別人貼的連結：登入還原之後照樣到那一則', (tester) async {
      final target = server.seed('sales', '這一則')['id'] as String;
      server.seedMany('sales', 150);
      final app = await runOidea(tester, server, location: '/chat/channel/sales?messageId=$target');
      await app.settle();
      expect(isOnScreen(tester, '這一則', channelKey('sales')), isTrue);
      expect(highlighted('這一則'), findsOneWidget);
    });

    testWidgets('訊息已經刪掉：說明找不到，停在原本的位置', (tester) async {
      final app = await runOidea(tester, server, location: '/chat/channel/sales?messageId=nope');
      await app.settle();
      expect(find.byType(SnackBar), findsOneWidget);
      expect(find.text('客戶回信了'), findsOneWidget);
      expect(app.location, '/chat/channel/sales');
    });

    testWidgets('點了桌面通知也到得了；看不懂的連結開通知清單', (tester) async {
      server.addChannel('dm1', type: 'dm', members: {meId, mingId});
      final page = (await runOidea(tester, server, location: '/projects')).page
        ..desktopNotice = DesktopNotice.allowed
        ..setForeground(false);
      server.post('dm1', '在嗎');
      await settleChat(tester);
      page.notices.single.onTap();
      await settleChat(tester);
      await settleChat(tester);
      expect(isOnScreen(tester, '在嗎', channelKey('dm1')), isTrue);
      expect(highlighted('在嗎'), findsOneWidget);
    });
  });

  group('斷線重連', () {
    testWidgets('收到 ready 就重抓正在看的頻道與討論串；離開後不再抓', (tester) async {
      final parent = server.seed('design', '主訊息')['id'] as String;
      server.seed('design', '第一則回覆', parentId: parent);
      final app = await runOidea(tester, server, location: '/chat/channel/design?thread=$parent');
      int fetches() => server.count('getMessages design') + server.count('getThread $parent');
      final opened = fetches();

      server.disconnect();
      server
        ..seed('design', '斷線時頻道的訊息')
        ..seed('design', '斷線時的回覆', parentId: parent)
        ..ready();
      await settleChat(tester);
      expect(fetches(), greaterThan(opened));
      expect(find.text('斷線時頻道的訊息'), findsOneWidget);
      expect(find.text('斷線時的回覆'), findsOneWidget);

      await app.go('/projects');
      final left = fetches();
      server.ready();
      await settleChat(tester);
      expect(fetches(), left);
    });
  });

  group('貼上與拖曳檔案', () {
    PickedFile file(String name) => PickedFile(name: name, bytes: Uint8List(8), mimeType: 'application/pdf');

    Finder attached(ConversationKey key, String name) => find.descendant(
          of: find.byWidgetPredicate((w) => w is MessageComposer && w.conversation == key),
          matching: find.text(name),
        );

    testWidgets('貼上的加到最後用的輸入框', (tester) async {
      final parent = server.seed('design', '主訊息')['id'] as String;
      final app = await runOidea(tester, server, location: '/chat/channel/design?thread=$parent');
      await app.tap(input(channelKey('design')));
      app.page.paste([file('a.pdf')]);
      await settleChat(tester);
      expect(attached(channelKey('design'), 'a.pdf'), findsOneWidget);

      await app.tap(input(thread('design', parent)));
      app.page.paste([file('b.pdf')]);
      await settleChat(tester);
      expect(attached(thread('design', parent), 'b.pdf'), findsOneWidget);
      expect(attached(channelKey('design'), 'b.pdf'), findsNothing);
    });

    testWidgets('拖到哪一邊就提示哪一邊，放開就加到那裡', (tester) async {
      final parent = server.seed('design', '主訊息')['id'] as String;
      final app = await runOidea(tester, server, location: '/chat/channel/design?thread=$parent');
      final inChannel = tester.getCenter(view(channelKey('design')));
      final inThread = tester.getCenter(view(thread('design', parent)));

      app.page.drag(FileDrag(position: inChannel));
      await settleChat(tester);
      expect(find.text('放開就會加到 #設計'), findsOneWidget);
      app.page.drag(FileDrag(position: inThread));
      await settleChat(tester);
      expect(find.text('放開就會加到 #設計'), findsNothing);
      expect(find.textContaining('放開就會加到'), findsOneWidget);
      app.page.drag(FileDrag.ended);
      await settleChat(tester);
      expect(find.textContaining('放開就會加到'), findsNothing);

      app.page.drag(FileDrag(position: inThread, files: [file('c.pdf')]));
      await settleChat(tester);
      expect(attached(thread('design', parent), 'c.pdf'), findsOneWidget);
      expect(attached(channelKey('design'), 'c.pdf'), findsNothing);
    });

    testWidgets('還沒加入的頻道說明原因', (tester) async {
      server.addChannel('ops', name: '維運', members: {mingId});
      final app = await runOidea(tester, server, location: '/chat/channel/ops');
      app.page.paste([file('a.pdf')]);
      await settleChat(tester);
      expect(find.text('加入 #維運 之後才能傳檔案'), findsOneWidget);
    });

    testWidgets('有對話框開著時不收', (tester) async {
      final app = await runOidea(tester, server);
      await app.tap(find.byTooltip('建立頻道'));
      await app.settle();
      app.page.paste([file('a.pdf')]);
      await settleChat(tester);
      expect(find.text('a.pdf'), findsNothing);
    });
  });

  group('手機寬度', () {
    testWidgets('列表一頁、對話一頁，返回回到列表', (tester) async {
      final app = await runOidea(tester, server, size: phone);
      expect(app.location, '/chat');
      expect(find.text('大家早'), findsNothing);
      await app.tap(row('設計'));
      expect(find.text('設計稿好了').hitTestable(), findsOneWidget);
      expect(row('業務').hitTestable(), findsNothing);
      await app.tap(find.byTooltip('回到列表'));
      expect(app.location, '/chat');
      expect(row('業務').hitTestable(), findsOneWidget);
    });

    testWidgets('系統的返回鍵：討論串 → 對話 → 列表', (tester) async {
      final parent = server.seed('design', '主訊息')['id'] as String;
      final app = await runOidea(tester, server, size: phone, location: '/chat/channel/design?thread=$parent');
      await tester.binding.handlePopRoute();
      await settleChat(tester);
      expect(app.location, '/chat/channel/design');

      // 有對話框開著時，先關對話框。
      await app.tap(find.byTooltip('在這裡搜尋'));
      expect(find.byType(Dialog), findsOneWidget);
      await tester.binding.handlePopRoute();
      await app.settle();
      expect(find.byType(Dialog), findsNothing);
      expect(app.location, '/chat/channel/design');

      await tester.binding.handlePopRoute();
      await settleChat(tester);
      expect(app.location, '/chat');
    });

    testWidgets('選單、搜尋、通知都在列表的標題列', (tester) async {
      final app = await runOidea(tester, server, size: phone);
      await app.tap(find.byTooltip('開啟選單'));
      await app.settle();
      expect(find.text('小公司'), findsOneWidget);
      await app.tap(find.descendant(of: find.byType(Drawer), matching: find.text('筆記')));
      await app.settle();
      expect(app.location, '/notes');
      expect(find.byType(Drawer), findsNothing);
    });

    testWidgets('視窗拉寬就變成並排，正在看的頻道不變', (tester) async {
      final app = await runOidea(tester, server, size: phone, location: '/chat/channel/design');
      await tester.enterText(input(channelKey('design')), '打到一半');
      tester.view.physicalSize = const Size(1280, 800);
      await app.settle();
      expect(row('業務').hitTestable(), findsOneWidget);
      expect(find.text('設計稿好了').hitTestable(), findsOneWidget);
      expect(typed(tester, channelKey('design')), '打到一半');
    });
  });
}
