import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/socket_service.dart';
import '../models/chat_events.dart';
import 'chat_event_bus.dart';
import 'chat_scope.dart';

/// 每個頻道正在輸入的人：頻道 id → 使用者 id → 名字。
final typingProvider = StateNotifierProvider<TypingController, Map<String, Map<String, String>>>((ref) {
  ref.watch(chatScopeProvider);
  return TypingController(ref.watch(chatEventBusProvider).stream);
});

class TypingController extends StateNotifier<Map<String, Map<String, String>>> {
  TypingController(Stream<ChatEvent> events) : super(const {}) {
    _events = events.listen((event) {
      switch (event) {
        case TypingChanged():
          _set(event.channelId, event.userId, event.typing ? event.displayName : null);
        case MessageCreated(:final message):
          _set(message.channelId, message.sender.id, null);
        default:
          break;
      }
    });
  }

  /// 對方關掉分頁時收不到「停止輸入」，所以自己過期。
  static const expiry = Duration(seconds: 6);

  late final StreamSubscription<ChatEvent> _events;
  final Map<(String, String), Timer> _timers = {};

  void _set(String channelId, String userId, String? name) {
    final id = (channelId, userId);
    _timers.remove(id)?.cancel();
    if (name != null) _timers[id] = Timer(expiry, () => _set(channelId, userId, null));
    final current = state[channelId] ?? const {};
    if (current[userId] == name) return;
    final next = {...current};
    name == null ? next.remove(userId) : next[userId] = name;
    state = {...state, channelId: next};
  }

  @override
  void dispose() {
    _events.cancel();
    for (final timer in _timers.values) {
      timer.cancel();
    }
    super.dispose();
  }
}

/// 告訴別人自己正在輸入。打字時一直呼叫也沒關係，幾秒才會送一次。
class TypingSender {
  TypingSender(this._socket, this._channelId);

  static const interval = Duration(seconds: 3);

  final SocketService _socket;
  final String _channelId;
  DateTime? _sentAt;

  void typing() {
    final now = DateTime.now();
    if (_sentAt != null && now.difference(_sentAt!) < interval) return;
    _sentAt = now;
    _socket.startTyping(_channelId);
  }

  void stop() {
    if (_sentAt == null) return;
    _sentAt = null;
    _socket.stopTyping(_channelId);
  }
}
