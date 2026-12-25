import 'dart:async';

import 'package:flutter/foundation.dart' show immutable;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../chat/models/chat_events.dart';
import '../../chat/state/chat_event_bus.dart';
import '../../chat/state/chat_scope.dart';

@immutable
class AppNotification {
  const AppNotification({
    required this.id,
    required this.type,
    required this.title,
    this.content,
    this.link,
    this.read = false,
    this.createdAt,
  });

  factory AppNotification.fromJson(Map<String, dynamic> json) {
    String? text(String key) => json[key] is String && (json[key] as String).isNotEmpty ? json[key] as String : null;
    return AppNotification(
      id: text('id') ?? '',
      type: text('type') ?? '',
      title: text('title') ?? '通知',
      content: text('content'),
      link: text('link'),
      read: json['read'] == true,
      createdAt: DateTime.tryParse(text('createdAt') ?? ''),
    );
  }

  final String id;
  final String type;
  final String title;
  final String? content;

  /// 後端給的站內連結，可能不是前端的路由，用之前要經過 `notificationRoute`。
  final String? link;
  final bool read;
  final DateTime? createdAt;
}

/// 鈴鐺上的未讀數：開頭抓一次，之後跟著即時事件走，重新連上時再對一次。
final unreadNotificationCountProvider = StateNotifierProvider<UnreadNotificationCount, int>((ref) {
  final signedIn = ref.watch(chatScopeProvider) != null;
  return UnreadNotificationCount(
    api: signedIn ? ref.watch(apiClientProvider) : null,
    events: ref.watch(chatEventBusProvider).stream,
  );
});

class UnreadNotificationCount extends StateNotifier<int> {
  UnreadNotificationCount({required ApiClient? api, required Stream<ChatEvent> events})
      : _api = api,
        super(0) {
    if (api == null) return;
    _events = events.listen((event) {
      switch (event) {
        case NotificationReceived(:final unreadCount):
          state = unreadCount ?? state + 1;
        case NotificationsChanged(:final unreadCount):
          // 後端算好的數字比排隊中的重抓新，那一次不用抓了。
          _timer?.cancel();
          state = unreadCount;
        case SocketReady():
          unawaited(refresh());
        case ChannelRead():
          // 讀了頻道或討論串，後端會把相關的通知一起標成已讀。
          if (state > 0) _refreshSoon();
        default:
          break;
      }
    });
    unawaited(refresh());
  }

  final ApiClient? _api;
  StreamSubscription<ChatEvent>? _events;
  Timer? _timer;

  void _refreshSoon() {
    _timer?.cancel();
    _timer = Timer(const Duration(seconds: 1), () => unawaited(refresh()));
  }

  Future<void> refresh() async {
    try {
      final count = (await _api?.getUnreadCount())?['count'];
      if (mounted && count is num) state = count.toInt();
    } catch (_) {
      // 抓不到就維持原本的數字，下次事件或重新連上時會更新。
    }
  }

  @override
  void dispose() {
    _events?.cancel();
    _timer?.cancel();
    super.dispose();
  }
}

/// 通知清單。開著的時候有新通知會自己更新。
final notificationsListProvider = FutureProvider.autoDispose<List<AppNotification>>((ref) async {
  final events = ref.watch(chatEventBusProvider).stream.listen((event) {
    if (event is NotificationReceived || event is NotificationsChanged || event is SocketReady) {
      ref.invalidateSelf();
    }
  });
  ref.onDispose(events.cancel);
  final rows = await ref.watch(apiClientProvider).getNotifications();
  return [
    for (final row in rows)
      if (row is Map) AppNotification.fromJson(Map<String, dynamic>.from(row)),
  ];
});
