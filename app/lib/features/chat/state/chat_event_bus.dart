import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/socket_service.dart';
import '../models/chat_events.dart';

final chatEventBusProvider = Provider<ChatEventBus>((ref) {
  final socket = ref.watch(socketProvider);
  final bus = ChatEventBus();
  final handlers = <String, void Function(dynamic)>{
    for (final name in SocketService.chatEvents)
      name: (dynamic data) {
        final event = ChatEvent.parse(name, data);
        if (event != null) bus.addFromServer(event);
      },
  };
  handlers.forEach(socket.addListener);
  ref.onDispose(() {
    handlers.forEach(socket.removeListener);
    bus.close();
  });
  return bus;
});

/// 聊天的所有變動都走這一條：後端推來的事件，以及自己操作後 REST 回來的結果。
///
/// 每個事件帶的都是「變動後的樣子」，所以同一件事從兩邊各來一次也沒關係。
/// 用非同步的廣播，處理事件途中再發事件也不會出錯。
class ChatEventBus {
  final _controller = StreamController<ChatEvent>.broadcast();
  final Map<String, int> _versions = {};

  Stream<ChatEvent> get stream => _controller.stream;

  void addFromServer(ChatEvent event) {
    final id = event.messageId;
    if (id != null) _versions[id] = versionOf(id) + 1;
    add(event);
  }

  /// 自己操作的結果。
  void add(ChatEvent event) {
    if (!_controller.isClosed) _controller.add(event);
  }

  /// 後端推過幾次這則訊息的狀態。操作前後不一樣，表示手上的 REST 回應可能已經舊了。
  int versionOf(String messageId) => _versions[messageId] ?? 0;

  void close() => _controller.close();
}
