import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/chat_api.dart';
import '../models/chat_events.dart';
import '../models/chat_models.dart';
import 'chat_event_bus.dart';
import 'chat_scope.dart';

/// 頻道裡釘選的訊息，新到舊。開著的時候有人釘選、編輯或刪除會自己更新。
final pinnedMessagesProvider =
    FutureProvider.autoDispose.family<List<ChatMessage>, String>((ref, channelId) async {
  ref.watch(chatScopeProvider);
  final events = ref.watch(chatEventBusProvider).stream.listen((event) {
    final changed = switch (event) {
      SocketReady() => true,
      PinChanged() => event.channelId == channelId,
      MessageUpdated(:final message) => message.channelId == channelId && message.pinned,
      MessageDeleted() => event.channelId == channelId,
      _ => false,
    };
    if (changed) ref.invalidateSelf();
  });
  ref.onDispose(events.cancel);
  final messages = await ref.watch(chatApiProvider).pinnedMessages(channelId);
  return messages..sort((a, b) => compareMessages(b, a));
});
