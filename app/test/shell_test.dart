import 'dart:ui' show Tristate;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart' show SemanticsNode;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/config/feature_flags.dart';
import 'package:oidea/features/admin/presentation/pages/admin_home_page.dart';
import 'package:oidea/features/admin/providers/admin_providers.dart';
import 'package:oidea/features/chat/presentation/pages/chat_page.dart';
import 'package:oidea/features/erp/presentation/pages/erp_home_page.dart';
import 'package:oidea/features/files/presentation/pages/files_gallery_page.dart';
import 'package:oidea/features/meeting/presentation/pages/meeting_home_page.dart';
import 'package:oidea/features/notes/presentation/pages/notes_home_page.dart';
import 'package:oidea/features/project/presentation/pages/project_home_page.dart';
import 'package:oidea/features/spreadsheets/presentation/pages/spreadsheets_home_page.dart';
import 'package:oidea/features/whiteboard/presentation/pages/whiteboard_home_page.dart';
import 'package:oidea/shared/widgets/oidea_sidebar.dart';

import 'support/admin_fakes.dart' show companyMe, ownerPerms;
import 'support/chat_fakes.dart';
import 'support/running_app.dart';

/// 導覽上的每一項各自該開哪一頁。
const _pages = <String, (String, Type)>{
  '通訊': ('/chat', ChatPage),
  '專案': ('/projects', ProjectHomePage),
  '會議': ('/meetings', MeetingHomePage),
  '白板': ('/whiteboard', WhiteboardHomePage),
  '筆記': ('/notes', NotesHomePage),
  '檔案': ('/files', FilesGalleryPage),
  '試算表': ('/sheets', SpreadsheetsHomePage),
  'ERP': ('/erp', ErpHomePage),
  '後台': ('/admin', AdminHomePage),
};

class _Server extends FakeChatServer {
  @override
  Future<List<dynamic>> getWhiteboards(String workspaceId) async => [];
  @override
  Future<List<dynamic>> getKnowledgePages(String workspaceId) async => [];
  @override
  Future<List<dynamic>> getSpreadsheets(String workspaceId) async => [];
  @override
  Future<List<dynamic>> getMeetings(String workspaceId) async => [];
  @override
  Future<List<dynamic>> getReminders(String workspaceId, {bool includeCompleted = false}) async => [];
}

const _wide = Size(1280, 800);
const _phone = Size(390, 800);
final _desktop = TargetPlatformVariant.only(TargetPlatform.windows);

void main() {
  late _Server server;

  setUp(() {
    server = _Server()
      ..addChannel('c1', name: '全公司', isDefault: true)
      ..addChannel('c2', name: '產品');
  });

  List<Override> asOwner({required bool meetings}) => [
        companyMeProvider.overrideWith((ref) async => companyMe(ownerPerms, role: 'owner')),
        meetingsEnabledProvider.overrideWithValue(meetings),
      ];

  Finder inSidebar(String label) => find.descendant(of: find.byType(OideaSidebar), matching: find.text(label));
  Finder inBottomBar(String label) => find.descendant(of: find.byType(NavigationBar), matching: find.text(label));

  /// 讀屏軟體依序會讀到的節點，被遮掉的不算。
  List<SemanticsNode> readable(WidgetTester tester) => tester.semantics.simulatedAccessibilityTraversal().toList();

  group('導覽的每一項都開對頁面', () {
    for (final meetings in [false, true]) {
      final labels = [for (final label in _pages.keys) if (meetings || label != '會議') label];
      final when = meetings ? '打開開會' : '關掉開會';

      testWidgets('側欄（$when）', variant: _desktop, (tester) async {
        final semantics = tester.ensureSemantics();
        final app = await runOidea(tester, server, extra: asOwner(meetings: meetings));
        expect(inSidebar('會議'), meetings ? findsOneWidget : findsNothing);

        for (final label in labels.reversed) {
          final (route, page) = _pages[label]!;
          await app.tap(inSidebar(label));
          expect(app.location, startsWith(route), reason: label);
          expect(find.byType(page), findsOneWidget, reason: label);

          final selected = [
            for (final node in readable(tester))
              if (_pages.keys.contains(node.label) && node.flagsCollection.isSelected == Tristate.isTrue) node.label,
          ];
          expect(selected, [label]);
        }
        semantics.dispose();
      });

      testWidgets('手機底部導覽（$when）', (tester) async {
        final app = await runOidea(tester, server, size: _phone, extra: asOwner(meetings: meetings));
        expect(inBottomBar('會議'), meetings ? findsOneWidget : findsNothing);

        for (final (index, label) in labels.indexed.toList().reversed) {
          final (route, page) = _pages[label]!;
          await app.tap(inBottomBar(label));
          // 會議頁自己在手機寬度會超出畫面；它預設關著，這裡只看導覽有沒有開對。
          if (label == '會議') tester.takeException();
          expect(app.location, startsWith(route), reason: label);
          expect(find.byType(page), findsOneWidget, reason: label);
          expect(tester.widget<NavigationBar>(find.byType(NavigationBar)).selectedIndex, index, reason: label);
        }
      });
    }
  });

  group('讀屏軟體', () {
    testWidgets('讀得到側欄每一項，知道是按鈕，也按得動', variant: _desktop, (tester) async {
      final semantics = tester.ensureSemantics();
      server
        ..seed('c2', '早安')
        ..seed('c2', '開工了');
      final app = await runOidea(tester, server, extra: asOwner(meetings: false));

      final buttons = {
        for (final node in readable(tester))
          if (node.flagsCollection.isButton) node.label,
      };
      expect(
        buttons,
        containsAll([
          '小公司，切換工作空間',
          '搜尋',
          '通知',
          '通訊，2 則未讀',
          for (final label in _pages.keys)
            if (label != '通訊' && label != '會議') label,
          '提醒',
          '快捷鍵',
          '收合側欄',
          '陳我，個人設定',
        ]),
      );

      tester.semantics.tap(find.semantics.byLabel('檔案'));
      await app.settle();
      expect(app.location, '/files');
      semantics.dispose();
    });

    testWidgets('手機底部導覽讀得到未讀數', (tester) async {
      final semantics = tester.ensureSemantics();
      server.seed('c2', '早安');
      await runOidea(tester, server, size: _phone, location: '/files');
      expect(readable(tester).map((n) => n.label), anyElement(allOf(contains('通訊'), contains('1 則未讀'))));
      semantics.dispose();
    });
  });

  group('關掉開會', () {
    for (final url in ['/meetings', '/meetings/room/m1', '/no-such-page']) {
      testWidgets('直接輸入 $url 會回到聊天', (tester) async {
        final app = await runOidea(tester, server, location: url);
        expect(app.location, startsWith('/chat'));
        expect(find.byType(ChatPage), findsOneWidget);
      });
    }

    testWidgets('登入頁不提會議；打開才提', (tester) async {
      await runOidea(tester, server, signedIn: false);
      expect(find.textContaining('白板'), findsWidgets);
      expect(find.textContaining('會議'), findsNothing);
      expect(find.textContaining('視訊'), findsNothing);
    });

    testWidgets('打開開會後，登入頁有提到', (tester) async {
      await runOidea(tester, server, signedIn: false, extra: [meetingsEnabledProvider.overrideWithValue(true)]);
      expect(find.textContaining('會議'), findsWidgets);
    });
  });

  testWidgets('公司名稱下面是成員人數，沒有方案名稱', (tester) async {
    await runOidea(tester, server);
    expect(inSidebar('3 位成員'), findsOneWidget);
    expect(find.textContaining('plan'), findsNothing);
  });

  group('搜尋', () {
    final searchPanel = find.text('搜尋訊息、任務、筆記、檔案');

    for (final size in [_wide, _phone]) {
      testWidgets('沒有浮動按鈕蓋住輸入框（寬 ${size.width.toInt()}）', (tester) async {
        await runOidea(tester, server, size: size, location: '/chat/channel/c1');
        expect(find.byType(FloatingActionButton), findsNothing);
      });
    }

    for (final (name, key) in [('Ctrl', LogicalKeyboardKey.control), ('⌘', LogicalKeyboardKey.meta)]) {
      testWidgets('打字到一半按 $name+K 一樣開得了', variant: _desktop, (tester) async {
        final app = await runOidea(tester, server, location: '/chat/channel/c1');
        await app.tap(find.byType(EditableText).last);
        await tester.sendKeyDownEvent(key);
        await tester.sendKeyEvent(LogicalKeyboardKey.keyK);
        await tester.sendKeyUpEvent(key);
        await app.settle();
        expect(searchPanel, findsOneWidget);
      });
    }

    testWidgets('手機從列表頁的標題列搜尋', (tester) async {
      final app = await runOidea(tester, server, size: _phone);
      await app.tap(find.byTooltip('搜尋'));
      expect(searchPanel, findsOneWidget);
    });
  });

  testWidgets('瀏覽器分頁的標題有未讀數，看過就不見', (tester) async {
    server
      ..seed('c2', '早安')
      ..seed('c2', '開工了');
    final app = await runOidea(tester, server, location: '/files');
    String title() => tester.widget<Title>(find.byType(Title)).title;
    expect(title(), '(2) Oidea');

    await app.go('/chat/channel/c2');
    await tester.pump(const Duration(seconds: 1));
    await app.settle();
    expect(title(), 'Oidea');
  });
}
