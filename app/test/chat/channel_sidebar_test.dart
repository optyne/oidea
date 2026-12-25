import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/theme/app_theme.dart';
import 'package:oidea/features/chat/platform/page_host.dart';
import 'package:oidea/features/chat/presentation/widgets/channel_sidebar.dart';
import 'package:oidea/features/chat/presentation/widgets/people_widgets.dart';
import 'package:oidea/shared/widgets/count_badge.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../support/chat_fakes.dart';
import '../support/chat_widget.dart';
import '../support/fake_page_host.dart';

/// 左欄畫出來的樣子：未讀粗體加數字、提到我的紅色數字、私訊對象在不在線上，以及桌面通知的詢問。
void main() {
  late FakeChatServer server;

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    server = FakeChatServer()
      ..addChannel('all', name: '全公司', isDefault: true)
      ..addChannel('design', name: '設計')
      ..addChannel('sales', name: '業務');
  });

  Finder label(String name) => find.descendant(of: find.byType(ChannelSidebar), matching: find.text(name));

  /// 那一列（整列可以按的範圍）。
  Finder row(String name) => find.ancestor(of: label(name), matching: find.byType(InkWell));

  FontWeight? weight(WidgetTester tester, String name) => tester.widget<Text>(label(name)).style?.fontWeight;

  Finder badgeOf(String name) => find.descendant(of: row(name), matching: find.byType(CountBadge));

  Color? badgeColor(WidgetTester tester, String name) {
    final box = tester.widget<Container>(find.descendant(of: badgeOf(name), matching: find.byType(Container)));
    return (box.decoration! as BoxDecoration).color;
  }

  /// 頭像右下角的綠點。整列的語意已經合成一句，所以看元件本身。
  Finder onlineDot(String name) => find.descendant(
        of: row(name),
        matching: find.byWidgetPredicate((w) => w is Semantics && w.properties.label == '在線上'),
      );

  Future<ChatApp> open(WidgetTester tester, {String? selectedId, FakePageHost? page}) => pumpChat(
        tester,
        server,
        ChannelSidebar(selectedId: selectedId),
        size: const Size(320, 700),
        // 預設不談桌面通知，免得卡片擋在列表上面。
        page: page ?? FakePageHost(desktopNotice: DesktopNotice.allowed),
      );

  group('未讀與提及', () {
    testWidgets('有未讀的頻道是粗體加灰色數字，沒有未讀的不加粗也沒有數字', (tester) async {
      server
        ..seed('design', '設計稿好了')
        ..seed('design', '再看一下');
      await open(tester);

      expect(weight(tester, '設計'), FontWeight.w700);
      final badge = tester.widget<CountBadge>(badgeOf('設計'));
      expect(badge.count, 2);
      expect(badge.urgent, isFalse);
      expect(find.descendant(of: badgeOf('設計'), matching: find.text('2')), findsOneWidget);
      expect(badgeColor(tester, '設計'), isNot(OideaTokens.danger));

      expect(weight(tester, '全公司'), FontWeight.w400);
      expect(badgeOf('全公司'), findsNothing);
      expect(find.bySemanticsLabel('#設計，2 則未讀'), findsOneWidget);
    });

    testWidgets('提到我的是紅色數字', (tester) async {
      server
        ..seed('sales', '客戶回信了')
        ..channels['sales']!['mentionCount'] = 1;
      await open(tester);

      final badge = tester.widget<CountBadge>(badgeOf('業務'));
      expect(badge.urgent, isTrue);
      expect(badgeColor(tester, '業務'), OideaTokens.danger);
      expect(weight(tester, '業務'), FontWeight.w700);
      expect(find.bySemanticsLabel('#業務，1 則未讀，提到你 1 次'), findsOneWidget);
    });

    testWidgets('數字取未讀與提及比較大的那個，超過 99 寫成 99+', (tester) async {
      server
        ..seedMany('design', 120)
        ..seed('sales', '只有一則')
        ..channels['sales']!['mentionCount'] = 3;
      await open(tester);

      expect(find.descendant(of: badgeOf('設計'), matching: find.text('99+')), findsOneWidget);
      expect(tester.widget<CountBadge>(badgeOf('業務')).count, 3);
    });

    testWidgets('開著的時候有新訊息：那一列馬上變粗體、數字跟著加；被提到就變紅', (tester) async {
      await open(tester, selectedId: 'all');
      expect(badgeOf('設計'), findsNothing);
      expect(weight(tester, '設計'), FontWeight.w400);

      server.post('design', '新的一則');
      await settleChat(tester);
      expect(weight(tester, '設計'), FontWeight.w700);
      expect(tester.widget<CountBadge>(badgeOf('設計')).count, 1);
      expect(tester.widget<CountBadge>(badgeOf('設計')).urgent, isFalse);

      server.post('design', '@[陳我]($meId) 看一下');
      await settleChat(tester);
      expect(tester.widget<CountBadge>(badgeOf('設計')).count, 2);
      expect(tester.widget<CountBadge>(badgeOf('設計')).urgent, isTrue);
      expect(badgeColor(tester, '設計'), OideaTokens.danger);
    });

    testWidgets('正在看的頻道沒有未讀時是半粗，跟未讀的粗體分得出來', (tester) async {
      server.seed('design', '設計稿好了');
      await open(tester, selectedId: 'all');
      expect(weight(tester, '全公司'), FontWeight.w600);
      expect(weight(tester, '設計'), FontWeight.w700);
    });

    testWidgets('點一列就去那個頻道', (tester) async {
      final app = await open(tester);
      await tester.tap(label('業務'));
      await settleChat(tester);
      expect(app.location, '/chat/channel/sales');
    });
  });

  group('私訊', () {
    setUp(() {
      server
        ..addChannel('dm-ming', type: 'dm', members: {meId, mingId})
        ..addChannel('dm-hua', type: 'dm', members: {meId, huaId})
        ..addChannel('dm-group', type: 'dm', members: {meId, mingId, huaId})
        ..online.add(mingId);
    });

    testWidgets('一對一顯示對方的頭像，在線上的有綠點', (tester) async {
      await open(tester);

      expect(find.descendant(of: row('王小明'), matching: find.byType(PresenceAvatar)), findsOneWidget);
      expect(onlineDot('王小明'), findsOneWidget);
      expect(find.descendant(of: row('李小華'), matching: find.byType(PresenceAvatar)), findsOneWidget);
      expect(onlineDot('李小華'), findsNothing);
    });

    testWidgets('對方上線、離線時綠點跟著變', (tester) async {
      await open(tester);

      server.push('presence', {'userId': huaId, 'online': true});
      await settleChat(tester);
      expect(onlineDot('李小華'), findsOneWidget);

      server.push('presence', {'userId': mingId, 'online': false});
      await settleChat(tester);
      expect(onlineDot('王小明'), findsNothing);
    });

    testWidgets('多人私訊列出所有人的名字，用群組圖示、沒有綠點', (tester) async {
      await open(tester);

      final group = row('王小明、李小華');
      expect(group, findsOneWidget);
      expect(find.descendant(of: group, matching: find.byIcon(Icons.group_outlined)), findsOneWidget);
      expect(find.descendant(of: group, matching: find.byType(PresenceAvatar)), findsNothing);
    });

    testWidgets('私訊的未讀一樣是粗體加數字', (tester) async {
      server.seed('dm-hua', '在嗎');
      await open(tester);
      expect(weight(tester, '李小華'), FontWeight.w700);
      expect(tester.widget<CountBadge>(badgeOf('李小華')).count, 1);
      expect(weight(tester, '王小明'), FontWeight.w400);
    });
  });

  testWidgets('頻道依種類用不同的圖示：公開是 #，私人是鎖頭', (tester) async {
    server.addChannel('secret', name: '機密', type: 'private');
    await open(tester);
    expect(find.descendant(of: row('機密'), matching: find.byIcon(Icons.lock_outline)), findsOneWidget);
    expect(find.descendant(of: row('設計'), matching: find.byIcon(Icons.tag)), findsOneWidget);
  });

  group('桌面通知', () {
    const question = '有人私訊或提到你時，要不要跳出桌面通知？';
    final card = find.widgetWithText(TextButton, '開啟桌面通知');

    testWidgets('還沒問過：只顯示詢問，使用者按了才去問瀏覽器，而且只問一次', (tester) async {
      final page = FakePageHost();
      await open(tester, page: page);
      expect(find.text(question), findsOneWidget);
      expect(page.asked, 0);

      await tester.tap(card);
      await settleChat(tester);
      expect(page.asked, 1);
      expect(find.text(question), findsNothing);
      expect(find.text('桌面通知開好了，有人找你時會跳出來'), findsOneWidget);
      expect(find.byTooltip('開啟桌面通知'), findsNothing);
    });

    testWidgets('按「不用了」就收起來並記住，之後留一顆小按鈕可以再開', (tester) async {
      final page = FakePageHost();
      await open(tester, page: page);

      await tester.tap(find.text('不用了'));
      await settleChat(tester);
      expect(find.text(question), findsNothing);
      expect(page.asked, 0);
      expect((await SharedPreferences.getInstance()).getBool('chat.desktopNotice.dismissed'), isTrue);

      await tester.tap(find.byTooltip('開啟桌面通知'));
      await settleChat(tester);
      expect(page.asked, 1);
    });

    testWidgets('之前按過「不用了」：不再主動問', (tester) async {
      SharedPreferences.setMockInitialValues({'chat.desktopNotice.dismissed': true});
      final page = FakePageHost();
      await open(tester, page: page);
      expect(find.text(question), findsNothing);
      expect(find.byTooltip('開啟桌面通知'), findsOneWidget);
      expect(page.asked, 0);
    });

    testWidgets('瀏覽器擋住時說明怎麼打開', (tester) async {
      final page = FakePageHost()..answer = DesktopNotice.blocked;
      await open(tester, page: page);

      await tester.tap(card);
      await settleChat(tester);
      expect(find.text('瀏覽器擋住了通知。請按網址列左邊的圖示，把「通知」改成允許'), findsOneWidget);
      expect(find.text(question), findsNothing);
      expect(find.byTooltip('開啟桌面通知'), findsOneWidget);
    });

    testWidgets('已經允許或不支援：什麼都不顯示', (tester) async {
      for (final state in [DesktopNotice.allowed, DesktopNotice.unsupported]) {
        final page = FakePageHost(desktopNotice: state);
        await open(tester, page: page);
        expect(find.text(question), findsNothing, reason: '$state');
        expect(find.byTooltip('開啟桌面通知'), findsNothing, reason: '$state');
        expect(page.asked, 0);
        await tester.pumpWidget(const SizedBox());
      }
    });
  });
}
