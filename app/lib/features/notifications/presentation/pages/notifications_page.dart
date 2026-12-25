import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../../core/config/feature_flags.dart';
import '../../../../core/network/api_client.dart';
import '../../../../core/network/api_error.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/theme/context_colors.dart';
import '../../../../shared/feedback.dart';
import '../../../../shared/time_format.dart';
import '../../../../shared/widgets/common_widgets.dart';
import '../../../mentions/mention_markup.dart';
import '../../notification_route.dart';
import '../../providers/notifications_provider.dart';

class NotificationsPage extends ConsumerWidget {
  const NotificationsPage({super.key});

  static void _refresh(ProviderContainer app) {
    app
      ..invalidate(notificationsListProvider)
      ..read(unreadNotificationCountProvider.notifier).refresh();
  }

  /// 打開那則通知在說的東西，順便標成已讀。沒標成也不擋著打開。
  Future<void> _open(BuildContext context, AppNotification n) async {
    final app = ProviderScope.containerOf(context, listen: false);
    final api = app.read(apiClientProvider);
    if (!n.read) api.markNotificationRead(n.id).then((_) => _refresh(app)).ignore();
    await tryAction(context, fallback: '這則通知打不開，請稍後再試', () async {
      final route = await notificationRoute(n.link, api, meetingsEnabled: app.read(meetingsEnabledProvider));
      if (!context.mounted) return;
      route == null ? showNotice(context, '這則通知沒有可以打開的頁面') : context.go(route);
    });
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final list = ref.watch(notificationsListProvider);
    final hasUnread = list.valueOrNull?.any((n) => !n.read) ?? false;
    return Scaffold(
      appBar: AppBar(
        title: const Text('通知'),
        actions: [
          TextButton.icon(
            icon: const Icon(Icons.done_all, size: OideaSize.iconSm),
            label: const Text('全部標為已讀'),
            onPressed: hasUnread
                ? () => tryAction(context, () async {
                      final app = ProviderScope.containerOf(context, listen: false);
                      await app.read(apiClientProvider).markAllNotificationsRead();
                      _refresh(app);
                    })
                : null,
          ),
          const SizedBox(width: OideaSpace.space2),
        ],
      ),
      body: list.when(
        skipLoadingOnReload: true,
        skipError: true,
        loading: () => const LoadingWidget(),
        error: (e, _) => AppErrorWidget(
          message: apiErrorMessage(e, fallback: '通知載入失敗，請稍後再試'),
          onRetry: () => ref.invalidate(notificationsListProvider),
        ),
        data: (list) => list.isEmpty
            ? const EmptyStateWidget(
                icon: Icons.notifications_none,
                title: '目前沒有通知',
                subtitle: '有人提到你、回覆你的討論串或指派任務給你時，會出現在這裡',
              )
            : RefreshIndicator(
                onRefresh: () => ref.refresh(notificationsListProvider.future),
                child: ListView.separated(
                  itemCount: list.length,
                  separatorBuilder: (_, __) => const Divider(height: 1),
                  itemBuilder: (context, i) => _Row(list[i], onTap: () => _open(context, list[i])),
                ),
              ),
      ),
    );
  }
}

class _Row extends StatelessWidget {
  const _Row(this.notification, {required this.onTap});

  final AppNotification notification;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final n = notification;
    final (icon, color) = switch (n.type) {
      'mention' => (Icons.alternate_email, OideaTokens.accent),
      'thread_reply' => (Icons.forum_outlined, OideaTokens.accent),
      'task_assigned' => (Icons.assignment_ind, Colors.orange),
      'meeting_invite' => (Icons.event, Colors.purple),
      _ => (Icons.notifications, Colors.grey),
    };
    final content = n.content;
    final muted = OideaType.caption.copyWith(color: context.mutedText);
    return ListTile(
      leading: ExcludeSemantics(
        child: CircleAvatar(backgroundColor: color, child: Icon(icon, color: Colors.white, size: OideaSize.iconMd)),
      ),
      title: Text(n.title, style: OideaType.body.copyWith(fontWeight: n.read ? FontWeight.w400 : FontWeight.w600)),
      subtitle: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (content != null)
            Text(plainMentions(content), maxLines: 2, overflow: TextOverflow.ellipsis, style: OideaType.bodySm),
          if (n.createdAt != null) Text(formatDayAndTime(n.createdAt!), style: muted),
        ],
      ),
      trailing: n.read
          ? null
          : Semantics(label: '未讀', child: const CircleAvatar(radius: 4, backgroundColor: OideaTokens.accent)),
      onTap: onTap,
    );
  }
}
