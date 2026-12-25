import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../features/notifications/providers/notifications_provider.dart';
import 'count_badge.dart';

/// 鈴鐺：未讀的通知數，點了開通知頁。
class NotificationBadge extends ConsumerWidget {
  const NotificationBadge({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final count = ref.watch(unreadNotificationCountProvider);
    return Stack(
      clipBehavior: Clip.none,
      children: [
        IconButton(
          icon: const Icon(Icons.notifications_outlined),
          tooltip: count > 0 ? '通知，$count 則未讀' : '通知',
          onPressed: () => context.go('/notifications'),
        ),
        if (count > 0)
          Positioned(
            right: 2,
            top: 2,
            child: IgnorePointer(child: CountBadge(count, urgent: true)),
          ),
      ],
    );
  }
}
