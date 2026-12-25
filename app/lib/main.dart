import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'core/config/feature_flags.dart';
import 'core/network/api_client.dart';
import 'core/theme/app_theme.dart';
import 'core/theme/theme_mode_provider.dart';
import 'core/router/app_router.dart';
import 'features/auth/providers/auth_provider.dart';
import 'features/auth/sso/browser_window.dart';
import 'features/auth/sso/sso_service.dart';
import 'features/chat/state/channel_list.dart';
import 'features/chat/state/desktop_notifier.dart';
import 'features/notifications/notification_route.dart';
import 'shared/widgets/common_widgets.dart';

void main() {
  // Web SSO: read the ticket from `/auth/callback#ticket=…` and clear it from
  // the address bar before anything else runs (no-op off web).
  final ssoCallback = captureWebSsoCallback(currentBrowserWindow());
  WidgetsFlutterBinding.ensureInitialized();
  runApp(ProviderScope(
    overrides: [
      pendingSsoCallbackProvider.overrideWithValue(PendingSsoCallback(ssoCallback)),
      openDesktopNoticeOverride,
    ],
    child: const OideaApp(),
  ));
}

/// 點了桌面通知就去那一頁；看不懂的連結開通知清單。
final openDesktopNoticeOverride = openLinkProvider.overrideWith((ref) => (link) async {
      String? route;
      try {
        route = await notificationRoute(
          link,
          ref.read(apiClientProvider),
          meetingsEnabled: ref.read(meetingsEnabledProvider),
        );
      } catch (_) {
        // 查不到對應的任務（例如已經刪掉），一樣開通知清單。
      }
      ref.read(routerProvider).go(route ?? '/notifications');
    });

class OideaApp extends ConsumerWidget {
  const OideaApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final router = ref.watch(routerProvider);
    final themeMode = ref.watch(themeModeProvider);
    final unread = ref.watch(chatBadgeProvider.select((badge) => badge.count));

    return MaterialApp.router(
      // 瀏覽器分頁的標題，切到別的分頁也看得到有幾則未讀。
      title: unread == 0 ? 'Oidea' : '(${unread > 99 ? '99+' : unread}) Oidea',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.lightTheme,
      darkTheme: AppTheme.darkTheme,
      themeMode: themeMode,
      routerConfig: router,
      builder: (context, child) => _SignInGate(child: child!),
    );
  }
}

/// 還不知道有沒有登入之前先顯示載入中，任何一頁都不開：
/// 不會閃過登入頁，重新整理或打開別人貼的連結也會停在原本的網址。
class _SignInGate extends ConsumerWidget {
  const _SignInGate({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final (restoring, problem) = ref.watch(authStateProvider.select((s) => (s.isRestoring, s.error)));
    return restoring ? Scaffold(body: LoadingWidget(message: problem)) : child;
  }
}
