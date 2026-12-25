import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/chat/presentation/chat_ui.dart';
import 'package:oidea/features/chat/presentation/widgets/channel_sidebar.dart';
import 'package:oidea/features/chat/presentation/widgets/people_widgets.dart';

import '../support/chat_fakes.dart';
import '../support/running_app.dart';

/// 頻道管理的對話框，在整個 App 裡實際點過一輪：建立、瀏覽加入、開私訊、加人、成員與說明。
void main() {
  late FakeChatServer server;

  setUp(() {
    server = FakeChatServer()
      ..addChannel('all', name: '全公司', isDefault: true, canManage: true)
      ..addChannel('design', name: '設計', description: '放設計稿', canManage: true)
      ..addChannel('sales', name: '業務');
  });

  Finder sidebarRow(String name) => find.descendant(of: find.byType(ChannelSidebar), matching: find.text(name));

  /// 最上面那個對話框裡的東西。
  Finder inDialog(Finder matching) => find.descendant(of: find.byType(Dialog).last, matching: matching);

  Finder dialogTitled(String title) => find.byWidgetPredicate((w) => w is ChatDialog && w.title == title);

  Finder field(String label) => find.widgetWithText(TextField, label);

  bool enabled(WidgetTester tester, Finder button) => tester.widget<ButtonStyleButton>(button).onPressed != null;

  Finder person(String name) => find.widgetWithText(CheckboxListTile, name);

  /// 在選人的清單裡找到名字再勾起來（清單很長時不用捲）。
  Future<void> pick(RunningApp app, String name) async {
    await app.tester.enterText(find.descendant(of: find.byType(PeoplePicker), matching: find.byType(TextField)), name);
    await app.tester.pump();
    await app.tap(person(name));
  }

  /// 送出的 createChannel 內容。
  Map<String, dynamic> created() {
    final call = server.calls.lastWhere((c) => c.startsWith('createChannel '));
    return jsonDecode(call.substring('createChannel '.length)) as Map<String, dynamic>;
  }

  group('建立頻道', () {
    Future<RunningApp> openCreate(WidgetTester tester) async {
      final app = await runOidea(tester, server);
      await app.tap(find.byTooltip('建立頻道'));
      expect(dialogTitled('建立頻道'), findsOneWidget);
      return app;
    }

    testWidgets('預設是公開頻道：建好就進去，接著問要不要加人', (tester) async {
      final app = await openCreate(tester);
      final create = find.widgetWithText(FilledButton, '建立');
      expect(enabled(tester, create), isFalse, reason: '沒有名稱不能建立');
      expect(find.text('公司裡的每個人都找得到、可以加入。'), findsOneWidget);

      await tester.enterText(field('名稱'), '行銷');
      await tester.enterText(field('說明（可以不填）'), '活動與素材');
      await tester.pump();
      await app.tap(create);

      expect(created(), {'workspaceId': workspaceId, 'name': '行銷', 'type': 'public', 'description': '活動與素材'});
      final id = server.channels.entries.firstWhere((e) => e.value['name'] == '行銷').key;
      expect(app.location, '/chat/channel/$id');
      expect(sidebarRow('行銷'), findsOneWidget);
      expect(dialogTitled('把同事加入 #行銷'), findsOneWidget);
    });

    testWidgets('打開「私人頻道」就建成私人的，左欄是鎖頭', (tester) async {
      final app = await openCreate(tester);
      await tester.enterText(field('名稱'), '人事');
      await app.tap(find.byType(Switch));
      expect(find.text('只有被加入的人看得到。'), findsOneWidget);
      await app.tap(find.widgetWithText(FilledButton, '建立'));

      expect(created()['type'], 'private');
      expect(created().containsKey('description'), isFalse);
      expect(
        find.descendant(
          of: find.ancestor(of: sidebarRow('人事'), matching: find.byType(InkWell)),
          matching: find.byIcon(Icons.lock_outline),
        ),
        findsOneWidget,
      );
    });

    testWidgets('建好後馬上加人：自己不在名單裡，加完說明加了幾個', (tester) async {
      final app = await openCreate(tester);
      await tester.enterText(field('名稱'), '行銷');
      await tester.pump();
      await app.tap(find.widgetWithText(FilledButton, '建立'));
      final id = server.channels.entries.firstWhere((e) => e.value['name'] == '行銷').key;

      expect(person('陳我'), findsNothing);
      final add = find.widgetWithText(FilledButton, '加入');
      expect(enabled(tester, add), isFalse);

      await pick(app, '王小明');
      await pick(app, '李小華');
      await app.tap(find.widgetWithText(FilledButton, '加入 2 個人'));

      expect(server.calls, contains('addChannelMembers $id $mingId,$huaId'));
      expect(find.byType(Dialog), findsNothing);
      expect(find.text('已把 2 個人加入 #行銷'), findsOneWidget);
    });

    testWidgets('「先不用」跳過加人', (tester) async {
      final app = await openCreate(tester);
      await tester.enterText(field('名稱'), '行銷');
      await tester.pump();
      await app.tap(find.widgetWithText(FilledButton, '建立'));

      await app.tap(find.text('先不用'));
      expect(find.byType(Dialog), findsNothing);
      expect(server.count('addChannelMembers'), 0);
      expect(find.textContaining('已把'), findsNothing);
    });

    testWidgets('連 # 一起打也可以；按 Enter 就送出', (tester) async {
      await openCreate(tester);
      await tester.enterText(field('名稱'), '＃ 行銷');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await tester.pump();
      expect(created()['name'], '行銷');
    });

    testWidgets('名稱重複：留在原地說明，改名後可以再送', (tester) async {
      final app = await openCreate(tester);
      await tester.enterText(field('名稱'), '設計');
      await tester.pump();
      await app.tap(find.widgetWithText(FilledButton, '建立'));

      expect(find.text('已經有同名的頻道'), findsOneWidget);
      expect(dialogTitled('建立頻道'), findsOneWidget);
      expect(app.location, '/chat/channel/all');

      await tester.enterText(field('名稱'), '設計二組');
      await tester.pump();
      await app.tap(find.widgetWithText(FilledButton, '建立'));
      expect(find.text('已經有同名的頻道'), findsNothing);
      expect(dialogTitled('把同事加入 #設計二組'), findsOneWidget);
    });

    testWidgets('取消就什麼都不做', (tester) async {
      final app = await openCreate(tester);
      await tester.enterText(field('名稱'), '行銷');
      await app.tap(find.text('取消'));
      expect(find.byType(Dialog), findsNothing);
      expect(server.count('createChannel'), 0);
    });
  });

  group('瀏覽頻道', () {
    setUp(() {
      server
        ..addChannel('lunch', name: '午餐團', members: {mingId, huaId}, description: '今天吃什麼')
        ..addChannel('book', name: '讀書會', members: {mingId})
        ..addChannel('secret', name: '機密', type: 'private', members: {mingId});
    });

    Future<RunningApp> openBrowse(WidgetTester tester) async {
      final app = await runOidea(tester, server);
      await app.tap(find.text('瀏覽頻道'));
      expect(dialogTitled('瀏覽頻道'), findsOneWidget);
      return app;
    }

    Finder channelRow(String title) => find.widgetWithText(ListTile, title);
    Finder joinButton(String title) => find.descendant(of: channelRow(title), matching: find.byType(OutlinedButton));

    testWidgets('列出所有公開頻道：加入過的標「已加入」，沒加入的可以加入；看不到別人的私人頻道', (tester) async {
      await openBrowse(tester);

      expect(find.descendant(of: channelRow('#設計'), matching: find.text('已加入')), findsOneWidget);
      expect(joinButton('#設計'), findsNothing);
      expect(joinButton('#午餐團'), findsOneWidget);
      expect(inDialog(find.text('2 人　今天吃什麼')), findsOneWidget);
      expect(inDialog(find.text('#機密')), findsNothing);
    });

    testWidgets('打字篩選名稱與說明，找不到時說明', (tester) async {
      await openBrowse(tester);
      final search = field('找頻道');

      await tester.enterText(search, '午餐');
      await tester.pump();
      expect(inDialog(find.text('#午餐團')), findsOneWidget);
      expect(inDialog(find.text('#讀書會')), findsNothing);

      await tester.enterText(search, '吃什麼');
      await tester.pump();
      expect(inDialog(find.text('#午餐團')), findsOneWidget);

      await tester.enterText(search, '不存在');
      await tester.pump();
      expect(find.text('找不到「不存在」'), findsOneWidget);
    });

    testWidgets('按「加入」：留在清單裡變成「已加入」，左欄多出這個頻道', (tester) async {
      final app = await openBrowse(tester);
      expect(sidebarRow('午餐團'), findsNothing);

      await app.tap(joinButton('#午餐團'));

      expect(server.count('joinChannel lunch'), 1);
      expect(dialogTitled('瀏覽頻道'), findsOneWidget);
      expect(find.descendant(of: channelRow('#午餐團'), matching: find.text('已加入')), findsOneWidget);
      expect(sidebarRow('午餐團'), findsOneWidget);
      expect(inDialog(find.text('3 人　今天吃什麼')), findsOneWidget);
    });

    testWidgets('點頻道那一列可以先進去看，不會自動加入', (tester) async {
      final app = await openBrowse(tester);
      await app.tap(inDialog(find.text('#讀書會')));

      expect(find.byType(Dialog), findsNothing);
      expect(app.location, '/chat/channel/book');
      expect(server.count('joinChannel'), 0);
    });

    testWidgets('加入失敗（頻道剛被刪掉）：說明原因，清單重抓後那個頻道不見了', (tester) async {
      final app = await openBrowse(tester);
      server
        ..channels.remove('book')
        ..failNext('joinChannel', httpError(404, {'message': '頻道不存在'}));

      await app.tap(joinButton('#讀書會'));

      expect(find.text('頻道不存在'), findsOneWidget);
      expect(inDialog(find.text('#讀書會')), findsNothing);
      expect(dialogTitled('瀏覽頻道'), findsOneWidget);
    });
  });

  group('開私訊', () {
    Future<RunningApp> openNewDm(WidgetTester tester) async {
      final app = await runOidea(tester, server);
      await app.tap(find.byTooltip('開私訊'));
      expect(dialogTitled('開私訊'), findsOneWidget);
      return app;
    }

    testWidgets('選一個人開一對一：名單沒有自己，沒選人不能開始', (tester) async {
      final app = await openNewDm(tester);
      expect(person('陳我'), findsNothing);
      expect(enabled(tester, find.widgetWithText(FilledButton, '開始聊')), isFalse);

      await pick(app, '王小明');
      await app.tap(find.widgetWithText(FilledButton, '開始聊'));

      expect(server.calls, contains('openDm $mingId'));
      final id = server.channels.entries.firstWhere((e) => e.value['type'] == 'dm').key;
      expect(app.location, '/chat/channel/$id');
      expect(find.byType(Dialog), findsNothing);
      expect(sidebarRow('王小明'), findsOneWidget);
    });

    testWidgets('選好幾個人開多人私訊，選錯的可以取消', (tester) async {
      server.addUser('u-mei', '林小美', username: 'mei');
      final app = await openNewDm(tester);

      await pick(app, '王小明');
      await pick(app, '林小美');
      await pick(app, '李小華');
      expect(find.widgetWithText(FilledButton, '跟 3 個人一起聊'), findsOneWidget);

      await app.tap(find.byTooltip('取消選取 林小美'));
      await app.tap(find.widgetWithText(FilledButton, '跟 2 個人一起聊'));

      expect(server.calls, contains('openDm $mingId,$huaId'));
      expect(sidebarRow('王小明、李小華'), findsOneWidget);
    });

    testWidgets('最多選 7 個人：第 8 個選不進去並說明', (tester) async {
      final ids = [for (var i = 1; i <= 8; i++) 'u-c$i'];
      for (final (i, id) in ids.indexed) {
        server.addUser(id, '同事0${i + 1}', username: 'c${i + 1}');
      }
      final app = await openNewDm(tester);

      for (var i = 1; i <= 7; i++) {
        await pick(app, '同事0$i');
      }
      expect(find.widgetWithText(FilledButton, '跟 7 個人一起聊'), findsOneWidget);

      await pick(app, '同事08');
      expect(find.text('最多選 7 個人'), findsOneWidget);
      expect(tester.widget<CheckboxListTile>(person('同事08')).value, isFalse);
      expect(find.widgetWithText(FilledButton, '跟 7 個人一起聊'), findsOneWidget);

      await app.tap(find.widgetWithText(FilledButton, '跟 7 個人一起聊'));
      expect(server.calls, contains('openDm ${ids.take(7).join(',')}'));
    });

    testWidgets('跟這些人已經有私訊：直接回到原本那一個', (tester) async {
      server.addChannel('dm-ming', type: 'dm', members: {meId, mingId});
      final app = await openNewDm(tester);
      final before = server.channels.length;

      await pick(app, '王小明');
      await app.tap(find.widgetWithText(FilledButton, '開始聊'));

      expect(app.location, '/chat/channel/dm-ming');
      expect(server.channels.length, before);
      expect(sidebarRow('王小明'), findsOneWidget);
    });

    testWidgets('開不成：留在對話框裡說明原因，可以再試', (tester) async {
      final app = await openNewDm(tester);
      server.failNext('openDm', httpError(400, {'message': '私訊最多 8 個人'}));
      await pick(app, '王小明');
      await app.tap(find.widgetWithText(FilledButton, '開始聊'));

      expect(find.text('私訊最多 8 個人'), findsOneWidget);
      expect(dialogTitled('開私訊'), findsOneWidget);
      expect(app.location, '/chat/channel/all');

      await app.tap(find.widgetWithText(FilledButton, '開始聊'));
      expect(find.byType(Dialog), findsNothing);
      expect(server.count('openDm'), 2);
    });

    testWidgets('左欄沒有私訊時，「找同事聊聊」也開得了', (tester) async {
      final app = await runOidea(tester, server);
      await app.tap(find.text('找同事聊聊'));
      expect(dialogTitled('開私訊'), findsOneWidget);
    });
  });

  group('成員與說明', () {
    /// 從對話上方的標題打開。
    Future<RunningApp> openDetails(WidgetTester tester, String channelId, String title) async {
      final app = await runOidea(tester, server, location: '/chat/channel/$channelId');
      await app.tap(find.bySemanticsLabel('$title，看成員與說明'));
      expect(dialogTitled(title), findsOneWidget);
      return app;
    }

    Finder member(String name) => find.widgetWithText(ListTile, name);
    Finder removeButton(String name) => find.descendant(of: member(name), matching: find.text('移出'));

    testWidgets('看得到說明與每個成員，自己有標示', (tester) async {
      await openDetails(tester, 'design', '#設計');

      expect(inDialog(find.text('公開頻道，公司裡的人都能加入')), findsOneWidget);
      expect(inDialog(find.text('放設計稿')), findsOneWidget);
      expect(find.text('成員 3'), findsOneWidget);
      expect(member('陳我（你）'), findsOneWidget);
      expect(member('王小明'), findsOneWidget);
      expect(member('李小華'), findsOneWidget);
    });

    testWidgets('管理員可以編輯、移出別人、刪除頻道；不能移出自己', (tester) async {
      await openDetails(tester, 'design', '#設計');

      expect(find.text('編輯'), findsOneWidget);
      expect(removeButton('王小明'), findsOneWidget);
      expect(removeButton('李小華'), findsOneWidget);
      expect(removeButton('陳我（你）'), findsNothing);
      expect(find.text('刪除頻道'), findsOneWidget);
      expect(find.text('離開頻道'), findsOneWidget);
      expect(find.text('加入同事'), findsOneWidget);
    });

    testWidgets('一般成員只能加人與離開', (tester) async {
      await openDetails(tester, 'sales', '#業務');

      expect(find.text('編輯'), findsNothing);
      expect(find.text('移出'), findsNothing);
      expect(find.text('刪除頻道'), findsNothing);
      expect(find.text('離開頻道'), findsOneWidget);
      expect(find.text('加入同事'), findsOneWidget);
    });

    testWidgets('全公司頻道不能離開、刪除，也不能移出任何人', (tester) async {
      await openDetails(tester, 'all', '#全公司');

      expect(inDialog(find.text('全公司的人都在這裡')), findsOneWidget);
      expect(find.text('離開頻道'), findsNothing);
      expect(find.text('刪除頻道'), findsNothing);
      expect(find.text('移出'), findsNothing);
    });

    testWidgets('私訊只列出成員，沒有離開、刪除、加人、移出', (tester) async {
      server.addChannel('dm-ming', type: 'dm', members: {meId, mingId}, canManage: true);
      await openDetails(tester, 'dm-ming', '王小明');

      expect(find.text('成員 2'), findsOneWidget);
      for (final action in ['離開頻道', '刪除頻道', '加入同事', '移出', '編輯']) {
        expect(find.text(action), findsNothing, reason: action);
      }
    });

    testWidgets('還沒加入的公開頻道：看得到成員，但沒有離開與加人', (tester) async {
      server.addChannel('lunch', name: '午餐團', members: {mingId});
      await openDetails(tester, 'lunch', '#午餐團');

      expect(member('王小明'), findsOneWidget);
      expect(find.text('離開頻道'), findsNothing);
      expect(find.text('加入同事'), findsNothing);
    });

    group('移出成員', () {
      testWidgets('確認後移出，名單跟著少一個人', (tester) async {
        final app = await openDetails(tester, 'design', '#設計');
        await app.tap(removeButton('王小明'));
        expect(find.text('王小明 不會再收到 #設計 的訊息。'), findsOneWidget);
        expect(server.count('removeChannelMember'), 0, reason: '還沒確認');

        await app.tap(find.widgetWithText(FilledButton, '移出'));

        expect(server.calls, contains('removeChannelMember design $mingId'));
        expect(member('王小明'), findsNothing);
        expect(find.text('成員 2'), findsOneWidget);
        expect(dialogTitled('#設計'), findsOneWidget);
      });

      testWidgets('按取消就不移出', (tester) async {
        final app = await openDetails(tester, 'design', '#設計');
        await app.tap(removeButton('王小明'));
        await app.tap(find.widgetWithText(TextButton, '取消'));

        expect(server.count('removeChannelMember'), 0);
        expect(member('王小明'), findsOneWidget);
      });

      testWidgets('失敗時說明原因，人還在名單上', (tester) async {
        final app = await openDetails(tester, 'design', '#設計');
        server.failNext('removeChannelMember', httpError(403, {'message': '只有頻道管理員可以移出成員'}));
        await app.tap(removeButton('王小明'));
        await app.tap(find.widgetWithText(FilledButton, '移出'));

        expect(find.text('只有頻道管理員可以移出成員'), findsOneWidget);
        expect(member('王小明'), findsOneWidget);
      });
    });

    group('加入同事', () {
      testWidgets('只列出還不在頻道裡的人；加完名單跟著更新', (tester) async {
        server.addChannel('book', name: '讀書會', members: {meId, mingId});
        final app = await openDetails(tester, 'book', '#讀書會');
        expect(find.text('成員 2'), findsOneWidget);

        await app.tap(find.text('加入同事'));
        expect(dialogTitled('把同事加入 #讀書會'), findsOneWidget);
        expect(person('李小華'), findsOneWidget);
        expect(person('王小明'), findsNothing);
        expect(person('陳我'), findsNothing);

        await app.tap(person('李小華'));
        await app.tap(find.widgetWithText(FilledButton, '加入 1 個人'));

        expect(server.calls, contains('addChannelMembers book $huaId'));
        expect(find.text('已把 1 個人加入 #讀書會'), findsOneWidget);
        expect(dialogTitled('把同事加入 #讀書會'), findsNothing);
        expect(find.text('成員 3'), findsOneWidget);
        expect(member('李小華'), findsOneWidget);
      });

      testWidgets('大家都在裡面了就說明沒有人可以選', (tester) async {
        final app = await openDetails(tester, 'design', '#設計');
        await app.tap(find.text('加入同事'));
        expect(find.text('沒有其他人可以選'), findsOneWidget);
        expect(enabled(tester, find.widgetWithText(FilledButton, '加入')), isFalse);
      });

      testWidgets('失敗時留在對話框裡說明原因；按取消不加人', (tester) async {
        server.addChannel('book', name: '讀書會', members: {meId, mingId});
        final app = await openDetails(tester, 'book', '#讀書會');
        await app.tap(find.text('加入同事'));
        server.failNext('addChannelMembers', httpError(403, {'message': '你不是這個頻道的成員'}));
        await app.tap(person('李小華'));
        await app.tap(find.widgetWithText(FilledButton, '加入 1 個人'));

        expect(find.text('你不是這個頻道的成員'), findsOneWidget);
        expect(dialogTitled('把同事加入 #讀書會'), findsOneWidget);

        await app.tap(inDialog(find.text('取消')));
        expect(dialogTitled('把同事加入 #讀書會'), findsNothing);
        expect(find.textContaining('已把'), findsNothing);
        expect(find.text('成員 2'), findsOneWidget);
      });
    });

    group('離開頻道', () {
      testWidgets('公開頻道：確認後離開，對話框關上，頻道從左欄的已加入清單拿掉', (tester) async {
        final app = await openDetails(tester, 'sales', '#業務');
        await app.tap(find.text('離開頻道'));
        expect(find.text('離開之後不會再收到這個頻道的訊息，隨時可以再加入。'), findsOneWidget);
        expect(server.count('leaveChannel'), 0, reason: '還沒確認');

        await app.tap(find.widgetWithText(FilledButton, '離開'));

        expect(server.count('leaveChannel sales'), 1);
        expect(find.byType(Dialog), findsNothing);

        // 公開頻道離開後還找得到、可以再加入。
        await app.go('/chat/channel/all');
        expect(sidebarRow('業務'), findsNothing);
        await app.tap(find.text('瀏覽頻道'));
        expect(
          find.descendant(of: find.widgetWithText(ListTile, '#業務'), matching: find.byType(OutlinedButton)),
          findsOneWidget,
        );
      });

      testWidgets('私人頻道：先提醒要有人再加才回得來', (tester) async {
        server.addChannel('hr', name: '人事', type: 'private');
        final app = await openDetails(tester, 'hr', '#人事');
        expect(inDialog(find.text('私人頻道，只有成員看得到')), findsOneWidget);

        await app.tap(find.text('離開頻道'));
        expect(find.text('離開之後要有人再把你加入，才看得到這個頻道。'), findsOneWidget);
        await app.tap(find.widgetWithText(FilledButton, '離開'));

        expect(server.count('leaveChannel hr'), 1);
        expect(find.byType(Dialog), findsNothing);
        expect(sidebarRow('人事'), findsNothing);
      });

      testWidgets('按取消就留著', (tester) async {
        final app = await openDetails(tester, 'sales', '#業務');
        await app.tap(find.text('離開頻道'));
        await app.tap(find.widgetWithText(TextButton, '取消'));

        expect(server.count('leaveChannel'), 0);
        expect(dialogTitled('#業務'), findsOneWidget);
      });

      testWidgets('失敗時說明原因，還在頻道裡', (tester) async {
        final app = await openDetails(tester, 'sales', '#業務');
        server.failNext('leaveChannel', httpError(400, {'message': '你是最後一位管理員'}));
        await app.tap(find.text('離開頻道'));
        await app.tap(find.widgetWithText(FilledButton, '離開'));

        expect(find.text('你是最後一位管理員'), findsOneWidget);
        expect(dialogTitled('#業務'), findsOneWidget);
        expect(sidebarRow('業務'), findsOneWidget);
      });
    });

    group('刪除頻道', () {
      testWidgets('確認後刪除，對話框關上，左欄沒有這個頻道了', (tester) async {
        final app = await openDetails(tester, 'design', '#設計');
        await app.tap(find.text('刪除頻道'));
        expect(find.text('頻道和裡面的訊息所有人都會看不到，而且沒辦法復原。'), findsOneWidget);
        expect(server.count('deleteChannel'), 0, reason: '還沒確認');

        await app.tap(find.widgetWithText(FilledButton, '刪除頻道'));

        expect(server.count('deleteChannel design'), 1);
        expect(find.byType(Dialog), findsNothing);
        expect(sidebarRow('設計'), findsNothing);
      });

      testWidgets('按取消就不刪', (tester) async {
        final app = await openDetails(tester, 'design', '#設計');
        await app.tap(find.text('刪除頻道'));
        await app.tap(find.widgetWithText(TextButton, '取消'));

        expect(server.count('deleteChannel'), 0);
        expect(dialogTitled('#設計'), findsOneWidget);
      });

      testWidgets('失敗時說明原因，頻道還在', (tester) async {
        final app = await openDetails(tester, 'design', '#設計');
        server.failNext('deleteChannel', httpError(403, {'message': '只有頻道管理員可以刪除頻道'}));
        await app.tap(find.text('刪除頻道'));
        await app.tap(find.widgetWithText(FilledButton, '刪除頻道'));

        expect(find.text('只有頻道管理員可以刪除頻道'), findsOneWidget);
        expect(dialogTitled('#設計'), findsOneWidget);
        expect(sidebarRow('設計'), findsOneWidget);
      });
    });

    group('別人動了這個頻道', () {
      testWidgets('我被移出：對話框（連同上面的確認視窗）自己關上', (tester) async {
        final app = await openDetails(tester, 'sales', '#業務');
        await app.tap(find.text('離開頻道'));
        expect(find.byType(Dialog), findsNWidgets(2));

        server.push('channelRemoved', {'channelId': 'sales', 'reason': 'removed'});
        await app.settle();
        expect(find.byType(Dialog), findsNothing);
      });
    });

    group('編輯頻道', () {
      Future<RunningApp> openEdit(WidgetTester tester) async {
        final app = await openDetails(tester, 'design', '#設計');
        await app.tap(find.text('編輯'));
        expect(dialogTitled('編輯頻道'), findsOneWidget);
        return app;
      }

      Map<String, dynamic> updated() {
        final call = server.calls.lastWhere((c) => c.startsWith('updateChannel design '));
        return jsonDecode(call.substring('updateChannel design '.length)) as Map<String, dynamic>;
      }

      testWidgets('帶出現在的內容，只送有改的欄位', (tester) async {
        final app = await openEdit(tester);
        expect(tester.widget<TextField>(field('名稱')).controller!.text, '設計');
        expect(tester.widget<TextField>(field('說明')).controller!.text, '放設計稿');
        expect(find.byType(Switch), findsNothing, reason: '建好之後不能改公開或私人');

        await tester.enterText(field('主題'), '本週：首頁改版');
        await app.tap(find.widgetWithText(FilledButton, '儲存'));

        expect(updated(), {'topic': '本週：首頁改版'});
        expect(dialogTitled('編輯頻道'), findsNothing);
        expect(inDialog(find.text('本週：首頁改版')), findsOneWidget);
      });

      testWidgets('把說明清空會送出空字串；改名後左欄跟著變', (tester) async {
        final app = await openEdit(tester);
        await tester.enterText(field('名稱'), '視覺設計');
        await tester.enterText(field('說明'), '');
        await tester.pump();
        await app.tap(find.widgetWithText(FilledButton, '儲存'));

        expect(updated(), {'name': '視覺設計', 'description': ''});
        expect(sidebarRow('視覺設計'), findsOneWidget);
      });

      testWidgets('儲存失敗：留在原地說明原因', (tester) async {
        final app = await openEdit(tester);
        server.failNext('updateChannel', httpError(409, {'message': '已經有同名的頻道', 'code': 'channel_name_taken'}));
        await tester.enterText(field('名稱'), '業務');
        await tester.pump();
        await app.tap(find.widgetWithText(FilledButton, '儲存'));

        expect(find.text('已經有同名的頻道'), findsOneWidget);
        expect(dialogTitled('編輯頻道'), findsOneWidget);
      });
    });
  });
}
