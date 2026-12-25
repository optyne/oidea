import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/chat_events.dart';
import '../models/chat_models.dart';
import 'chat_event_bus.dart';
import 'chat_scope.dart';

/// 目前在線上的人（使用者 id）。
final onlineUsersProvider = StateNotifierProvider<OnlineUsers, Set<String>>((ref) {
  ref.watch(chatScopeProvider);
  return OnlineUsers(ref.watch(chatEventBusProvider).stream);
});

class OnlineUsers extends StateNotifier<Set<String>> {
  OnlineUsers(Stream<ChatEvent> events) : super(const {}) {
    _sub = events.listen((e) {
      if (e is! PresenceChanged) return;
      _changedAt[e.userId] = ++_seq;
      _set({e.userId: e.online});
    });
  }

  late final StreamSubscription<ChatEvent> _sub;
  final Map<String, int> _changedAt = {};
  int _seq = 0;

  /// 開始抓資料前先記下來，交給 [seed]。
  int get mark => _seq;

  /// 接口回來的上線狀態。抓取期間事件改過的人以事件為準，舊回應不可以蓋掉新事件。
  void seed(Iterable<ChatUser> users, {required int since}) {
    if (!mounted) return;
    _set({
      for (final u in users)
        if ((_changedAt[u.id] ?? 0) <= since) u.id: u.online,
    });
  }

  void _set(Map<String, bool> changes) {
    final next = {...state};
    changes.forEach((id, online) => online ? next.add(id) : next.remove(id));
    if (next.length != state.length || !next.containsAll(state)) state = next;
  }

  @override
  void dispose() {
    _sub.cancel();
    super.dispose();
  }
}
