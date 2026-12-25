import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/socket_service.dart';
import 'chat_scope.dart';

/// 即時連線斷了一陣子（true）。
///
/// 登入憑證每 15 分鐘換一次，連線會跟著斷一下再接上；那種幾秒內就好的不用打擾使用者。
final chatOfflineProvider = StateNotifierProvider<ConnectionWatcher, bool>((ref) {
  final signedIn = ref.watch(chatScopeProvider) != null;
  return ConnectionWatcher(signedIn ? ref.watch(socketProvider) : null);
});

class ConnectionWatcher extends StateNotifier<bool> {
  ConnectionWatcher(this._socket) : super(false) {
    final socket = _socket;
    if (socket == null) return;
    socket
      ..addListener(SocketService.chatConnectedEvent, _onConnected)
      ..addListener(SocketService.chatDisconnectedEvent, _onDisconnected);
    if (!socket.isConnected) _onDisconnected(null);
  }

  static const grace = Duration(seconds: 4);

  final SocketService? _socket;
  Timer? _timer;

  void _onConnected(dynamic _) {
    _timer?.cancel();
    _timer = null;
    state = false;
  }

  void _onDisconnected(dynamic _) {
    // 一直重試失敗時會連續收到，從第一次斷線開始算。
    _timer ??= Timer(grace, () => state = true);
  }

  @override
  void dispose() {
    _timer?.cancel();
    _socket
      ?..removeListener(SocketService.chatConnectedEvent, _onConnected)
      ..removeListener(SocketService.chatDisconnectedEvent, _onDisconnected);
    super.dispose();
  }
}
