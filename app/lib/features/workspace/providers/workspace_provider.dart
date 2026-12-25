import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_error.dart';
import '../../chat/models/chat_events.dart';
import '../../chat/state/chat_event_bus.dart';
import '../workspace_storage.dart';

/// 未登入或請求失敗時回傳空列表（避免與 [authStateProvider] 循環依賴）。
/// 網路不穩或後端正在更新時先再試三次，免得有人以為自己沒有工作空間。
final workspacesProvider = FutureProvider<List<dynamic>>((ref) async {
  final api = ref.watch(apiClientProvider);
  for (var wait = 1;; wait *= 2) {
    try {
      return await api.getWorkspaces();
    } catch (e) {
      if (!isTemporary(e) || wait > 4) return [];
      await Future<void>.delayed(Duration(seconds: wait));
    }
  }
});

final currentWorkspaceIdProvider = StateProvider<String?>((ref) => null);

/// 被移出工作空間（後端推 `workspaceRemoved`）：切換選單重抓；
/// 被移出的正是現在這個的話，換到還在的另一個，沒有別的就回到「沒有工作空間」。
/// 聊天的狀態跟著 [currentWorkspaceIdProvider] 走，換掉就全部重來。放在主框架上。
final workspaceRemovalProvider = Provider<void>((ref) {
  Future<void> onRemoved(String removedId) async {
    final wasCurrent = ref.read(currentWorkspaceIdProvider) == removedId;
    if (wasCurrent) {
      // 先離開：這個工作空間的接口從現在起都是 403。
      ref.read(currentWorkspaceIdProvider.notifier).state = null;
    }
    ref.invalidate(workspacesProvider);
    if (!wasCurrent) return;
    final rest = await ref.read(workspacesProvider.future);
    // 等的時候使用者自己選了別的，就照他選的。
    if (ref.read(currentWorkspaceIdProvider) != null) return;
    final next = [
      for (final w in rest)
        if (w is Map && w['id'] is String && w['id'] != removedId) w['id'] as String,
    ].firstOrNull;
    ref.read(currentWorkspaceIdProvider.notifier).state = next;
    await WorkspaceStorage.write(next);
  }

  final events = ref.watch(chatEventBusProvider).stream.listen((event) {
    if (event is WorkspaceRemoved) unawaited(onRemoved(event.workspaceId));
  });
  ref.onDispose(events.cancel);
});
