import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/auth/providers/auth_provider.dart';
import 'package:oidea/features/chat/state/channel_list.dart';
import 'package:oidea/features/workspace/providers/workspace_provider.dart';

import 'package:shared_preferences/shared_preferences.dart';

import 'support/chat_fakes.dart';
import 'support/running_app.dart';

/// 重新整理頁面、隔天再打開分頁時，用上次留下的憑證還原登入。
void main() {
  late FakeChatServer server;

  setUp(() {
    server = FakeChatServer()
      ..addChannel('c1', name: '全公司', isDefault: true)
      ..addFile('f1', '合約.pdf', 'application/pdf');
  });

  testWidgets('停在原本的網址，工作空間也選好了', (tester) async {
    final app = await runOidea(tester, server, location: '/files');

    expect(app.location, '/files');
    expect(find.text('合約.pdf'), findsOneWidget);
    expect(find.text('請先選擇工作空間'), findsNothing);
  });

  testWidgets('連不上伺服器時不登出，連上了就繼續', (tester) async {
    server
      ..failNext('getMe')
      ..failNext('getMe', httpError(503));
    final app = await runOidea(tester, server, location: '/chat/channel/c1');

    expect(find.text('連不上伺服器，重新連線中…'), findsOneWidget);
    expect(app.tokens.accessToken, 'access');

    await tester.pump(const Duration(seconds: 2));
    await app.settle();
    expect(server.count('getMe'), 2);
    expect(find.text('連不上伺服器，重新連線中…'), findsOneWidget);

    await tester.pump(const Duration(seconds: 4));
    await app.settle();
    expect(app.location, '/chat/channel/c1');
    expect(find.text('傳訊息到 #全公司'), findsOneWidget);
    expect(app.container.read(authStateProvider).error, isNull);
  });

  testWidgets('後端說憑證失效才登出，並說明原因', (tester) async {
    server.failNext('getMe', httpError(401));
    final app = await runOidea(tester, server, location: '/files');

    expect(app.location, '/login');
    expect(find.text('登入已過期，請重新登入'), findsOneWidget);
    expect(app.tokens.accessToken, isNull);
    expect(server.count('getMe'), 1);
  });

  group('被移出工作空間（workspaceRemoved）', () {
    setUp(() => server.workspaces.add({'id': 'w2', 'name': '分公司', 'slug': 'branch'}));

    testWidgets('是現在這個：換到還在的另一個，聊天從那邊重新開始', (tester) async {
      server.addChannel('branch', name: '分公司公告');
      server.channels['branch']!['workspaceId'] = 'w2';
      final app = await runOidea(tester, server, location: '/chat/channel/c1');
      expect(app.container.read(currentWorkspaceIdProvider), 'w1');
      expect(app.container.read(channelListProvider).channels.map((c) => c.id), ['c1']);

      server.workspaces.removeWhere((w) => w['id'] == 'w1');
      server.push('workspaceRemoved', {'workspaceId': 'w1'});
      await app.settle();
      expect(app.container.read(currentWorkspaceIdProvider), 'w2');
      expect(app.container.read(channelListProvider).channels.map((c) => c.id), ['branch']);
      expect((await SharedPreferences.getInstance()).getString('current_workspace_id'), 'w2');
    });

    testWidgets('後端的清單還沒跟上（還列著被移出的那個）也不會選回去', (tester) async {
      final app = await runOidea(tester, server);
      server.push('workspaceRemoved', {'workspaceId': 'w1'});
      await app.settle();
      expect(app.container.read(currentWorkspaceIdProvider), 'w2');
    });

    testWidgets('沒有別的工作空間了：回到沒有工作空間的畫面，不留著舊的頻道', (tester) async {
      server.workspaces.removeWhere((w) => w['id'] == 'w2');
      final app = await runOidea(tester, server, location: '/chat/channel/c1');
      server.workspaces.clear();
      server.push('workspaceRemoved', {'workspaceId': 'w1'});
      await app.settle();
      expect(app.container.read(currentWorkspaceIdProvider), isNull);
      expect(app.container.read(channelListProvider).channels, isEmpty);
      expect((await SharedPreferences.getInstance()).getString('current_workspace_id'), isNull);
    });

    testWidgets('被移出的是別的工作空間：留在原地，只更新切換選單', (tester) async {
      final app = await runOidea(tester, server);
      final asked = server.count('getWorkspaces');
      server.workspaces.removeWhere((w) => w['id'] == 'w2');
      server.push('workspaceRemoved', {'workspaceId': 'w2'});
      await app.settle();
      expect(app.container.read(currentWorkspaceIdProvider), 'w1');
      expect(server.count('getWorkspaces'), asked + 1);
    });
  });

  group('工作空間清單', () {
    setUp(() => server
      ..workspaces.add({'id': 'w2', 'name': '分公司', 'slug': 'branch'})
      ..broken.add('getWorkspaces'));

    testWidgets('暫時抓不到會再試，選回上次那個', (tester) async {
      final app = await runOidea(tester, server, saved: {'current_workspace_id': 'w2'});
      expect(app.container.read(currentWorkspaceIdProvider), isNull);

      server.broken.clear();
      await tester.pump(const Duration(seconds: 1));
      await app.settle();
      expect(app.container.read(currentWorkspaceIdProvider), 'w2');
    });

    testWidgets('一直抓不到就說明，按重新整理後選回上次那個', (tester) async {
      final app = await runOidea(tester, server, saved: {'current_workspace_id': 'w2'});
      for (final wait in [1, 2, 4]) {
        await tester.pump(Duration(seconds: wait));
        await app.settle();
      }
      expect(find.text('找不到你的工作空間'), findsOneWidget);

      server.broken.clear();
      await app.tap(find.text('重新整理'));
      expect(app.container.read(currentWorkspaceIdProvider), 'w2');
      expect(find.text('找不到你的工作空間'), findsNothing);
    });
  });
}
