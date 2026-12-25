import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:oidea/core/platform/open_url.dart';
import 'package:oidea/core/theme/app_theme.dart';
import 'package:oidea/features/chat/platform/page_host.dart';

import 'chat_fakes.dart';
import 'fake_page_host.dart';

/// 聊天畫面測試的外殼：假後端、假分頁，加上一個只記錄去了哪裡的路由。
class ChatApp {
  ChatApp(this.server, {FakePageHost? page}) : page = page ?? FakePageHost();

  final FakeChatServer server;
  final FakePageHost page;

  /// 開過的外部網址（檔案、下載）。
  final List<String> opened = [];
  late final GoRouter router;

  String get location => router.routeInformationProvider.value.uri.toString();

  List<Override> get overrides => [
        ...chatOverrides(server),
        pageHostProvider.overrideWithValue(page),
        openUrlProvider.overrideWithValue((url) async {
          opened.add(url);
          return true;
        }),
      ];
}

void useWindow(WidgetTester tester, Size size) {
  tester.view
    ..physicalSize = size
    ..devicePixelRatio = 1;
  addTearDown(tester.view.reset);
}

/// 把 [child] 放進聊天的環境裡畫出來，等第一批資料載入。
Future<ChatApp> pumpChat(
  WidgetTester tester,
  FakeChatServer server,
  Widget child, {
  Size size = const Size(700, 600),
  FakePageHost? page,
  List<Override> extra = const [],
}) async {
  useWindow(tester, size);
  final app = ChatApp(server, page: page)
    ..router = GoRouter(routes: [
      GoRoute(path: '/', builder: (_, __) => Scaffold(body: child)),
      GoRoute(path: '/:rest(.*)', builder: (_, state) => Text('去了 ${state.uri}')),
    ]);
  await tester.pumpWidget(ProviderScope(
    overrides: [...app.overrides, ...extra],
    child: MaterialApp.router(theme: AppTheme.lightTheme, routerConfig: app.router),
  ));
  await settleChat(tester);
  return app;
}

/// 讓排隊中的回應、事件與畫面都跑完。轉圈圈的動畫不會停，所以不能用 pumpAndSettle。
Future<void> settleChat(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 20));
  }
}

/// 滑鼠移到 [finder] 上面。
Future<TestGesture> hoverOver(WidgetTester tester, Finder finder) async {
  final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
  await mouse.addPointer(location: Offset.zero);
  addTearDown(mouse.removePointer);
  await mouse.moveTo(tester.getCenter(finder));
  await tester.pump(const Duration(milliseconds: 150));
  return mouse;
}

ProviderContainer containerOf(WidgetTester tester) =>
    ProviderScope.containerOf(tester.element(find.byType(MaterialApp)));
