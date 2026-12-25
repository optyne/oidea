import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/chat_api.dart';
import '../models/chat_events.dart';
import '../models/chat_models.dart';
import 'chat_event_bus.dart';
import 'chat_scope.dart';

final messageActionsProvider = Provider<MessageActions>((ref) => MessageActions(
      api: ref.watch(chatApiProvider),
      bus: ref.watch(chatEventBusProvider),
      myId: ref.watch(chatScopeProvider)?.userId ?? '',
    ));

/// 對已經送出的訊息做的事：表情、編輯、刪除、釘選。
///
/// 結果發到事件匯流，頻道、討論串、置頂清單會一起更新，不必等後端的即時事件。
/// 失敗時丟出原本的例外，由畫面顯示原因。
class MessageActions {
  const MessageActions({required ChatApi api, required ChatEventBus bus, required String myId})
      : _api = api,
        _bus = bus,
        _myId = myId;

  final ChatApi _api;
  final ChatEventBus _bus;
  final String _myId;

  /// 操作途中後端已經推了更新的狀態時，手上這份結果就不用了。
  Future<void> _apply(String messageId, Future<ChatEvent> Function() call) async {
    final version = _bus.versionOf(messageId);
    final event = await call();
    if (_bus.versionOf(messageId) == version) _bus.add(event);
  }

  /// 按表情：馬上看得到，失敗再變回來。
  Future<void> toggleReaction(ChatMessage message, String emoji) async {
    ReactionsChanged reactions(List<Reaction> list) => ReactionsChanged(
          messageId: message.id,
          channelId: message.channelId,
          parentId: message.parentId,
          reactions: list,
        );
    bool isMine(Reaction r) => r.userId == _myId && r.emoji == emoji;
    final add = !message.reactions.any(isMine);
    final before = _bus.versionOf(message.id);
    _bus.add(reactions([
      for (final r in message.reactions)
        if (!isMine(r)) r,
      if (add) Reaction(userId: _myId, emoji: emoji),
    ]));
    try {
      await _apply(message.id, () async => reactions(await _api.react(message.id, emoji, add: add)));
    } catch (_) {
      if (_bus.versionOf(message.id) == before) _bus.add(reactions(message.reactions));
      rethrow;
    }
  }

  /// 重抓這一則。畫面開很久，圖片與檔案的網址過期時用。
  Future<ChatMessage> reload(ChatMessage message) async {
    final fresh = await _api.message(message.id);
    _bus.add(MessageUpdated(fresh));
    return fresh;
  }

  Future<void> edit(ChatMessage message, String content) =>
      _apply(message.id, () async => MessageUpdated(await _api.edit(message.id, content)));

  Future<void> delete(ChatMessage message) => _apply(message.id, () async {
        await _api.delete(message.id);
        return MessageDeleted(
          id: message.id,
          channelId: message.channelId,
          parentId: message.parentId,
          tombstone: message.replyCount > 0,
        );
      });

  Future<void> setPinned(ChatMessage message, {required bool pinned}) => _apply(message.id, () async {
        await _api.setPinned(message.id, pinned: pinned);
        return PinChanged(messageId: message.id, channelId: message.channelId, pinned: pinned);
      });
}
