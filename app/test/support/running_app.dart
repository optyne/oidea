import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/api_client.dart';
import 'package:oidea/core/network/auth_session.dart';
import 'package:oidea/core/network/socket_service.dart';
import 'package:oidea/core/platform/open_url.dart';
import 'package:oidea/core/router/app_router.dart';
import 'package:oidea/features/chat/platform/page_host.dart';
import 'package:oidea/main.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'chat_fakes.dart';
import 'chat_widget.dart';
import 'fake_page_host.dart';

/// 跑起來的整個 App：真的登入還原、真的路由與主框架，只有後端、連線與瀏覽器分頁是假的。
class RunningApp {
  RunningApp(this.tester, this.server, this.page, this.tokens);

  final WidgetTester tester;
  final FakeChatServer server;
  final FakePageHost page;
  final MemoryTokenStore tokens;

  /// 開過的外部網址（檔案、下載）。
  final List<String> opened = [];

  ProviderContainer get container => ProviderScope.containerOf(tester.element(find.byType(OideaApp)));

  /// 網址列現在的位置。
  String get location => container.read(routerProvider).routerDelegate.currentConfiguration.uri.toString();

  Future<void> go(String location) async {
    container.read(routerProvider).go(location);
    await settle();
  }

  /// 點一下，等畫面跟上。
  Future<void> tap(Finder finder) async {
    await tester.tap(finder);
    await settle();
  }

  /// 等資料回來，也等過場動畫（換頁、對話框、抽屜）跑完。
  Future<void> settle() async {
    await settleChat(tester);
    await tester.pump(const Duration(milliseconds: 400));
    await settleChat(tester);
  }
}

/// [location] 是打開時網址列上的位置，[saved] 是瀏覽器裡存過的設定。
Future<RunningApp> runOidea(
  WidgetTester tester,
  FakeChatServer server, {
  Size size = const Size(1280, 800),
  String location = '/',
  bool signedIn = true,
  Map<String, Object> saved = const {},
  FakePageHost? page,
  List<Override> extra = const [],
}) async {
  useWindow(tester, size);
  SharedPreferences.setMockInitialValues(saved);
  tester.platformDispatcher.defaultRouteNameTestValue = location;
  addTearDown(tester.platformDispatcher.clearDefaultRouteNameTestValue);

  final app = RunningApp(
    tester,
    server,
    page ?? FakePageHost(),
    MemoryTokenStore(accessToken: signedIn ? 'access' : null, refreshToken: signedIn ? 'refresh' : null),
  );
  await tester.pumpWidget(ProviderScope(
    overrides: [
      apiClientProvider.overrideWithValue(server),
      socketProvider.overrideWithValue(server.socket),
      authSessionProvider.overrideWithValue(AuthSession(store: app.tokens, refreshDio: Dio())),
      pageHostProvider.overrideWithValue(app.page),
      openUrlProvider.overrideWithValue((url) async {
        app.opened.add(url);
        return true;
      }),
      openDesktopNoticeOverride,
      ...extra,
    ],
    child: const OideaApp(),
  ));
  await settleChat(tester);
  await settleChat(tester);
  return app;
}
