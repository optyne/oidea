import 'package:dio/dio.dart' show CancelToken;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../models/chat_events.dart';
import '../models/chat_models.dart';

final chatApiProvider = Provider<ChatApi>((ref) => ChatApi(ref.watch(apiClientProvider)));

/// 聊天用到的接口，回傳有型別的資料。只做「送出、解析」，不放狀態。
class ChatApi {
  const ChatApi(this._api);

  final ApiClient _api;

  static List<Map<String, dynamic>> _maps(List<dynamic> list) =>
      [for (final e in list) if (e is Map) Map<String, dynamic>.from(e)];

  // ── 頻道 ──

  Future<List<Channel>> channels(String workspaceId) async =>
      _maps(await _api.getChannels(workspaceId)).map(Channel.fromJson).toList();

  Future<ChannelDetail> channel(String id) async => ChannelDetail.fromJson(await _api.getChannel(id));

  Future<Channel> createChannel({
    required String workspaceId,
    required String name,
    required bool isPrivate,
    String? description,
    List<String> memberIds = const [],
  }) async =>
      Channel.fromJson(await _api.createChannel({
        'workspaceId': workspaceId,
        'name': name,
        'type': isPrivate ? 'private' : 'public',
        if (description != null && description.isNotEmpty) 'description': description,
        if (memberIds.isNotEmpty) 'memberIds': memberIds,
      }));

  Future<Channel> openDm(String workspaceId, List<String> userIds) async =>
      Channel.fromJson(await _api.openDm(workspaceId, userIds));

  Future<Channel> updateChannel(String id, {String? name, String? description, String? topic}) async =>
      Channel.fromJson(await _api.updateChannel(id, {
        if (name != null) 'name': name,
        if (description != null) 'description': description,
        if (topic != null) 'topic': topic,
      }));

  Future<void> deleteChannel(String id) => _api.deleteChannel(id);
  Future<Channel> joinChannel(String id) async => Channel.fromJson(await _api.joinChannel(id));
  Future<void> leaveChannel(String id) => _api.leaveChannel(id);

  Future<ChannelDetail> addMembers(String id, List<String> userIds) async =>
      ChannelDetail.fromJson(await _api.addChannelMembers(id, userIds));

  /// 後端一律回移出後的 ChannelDetail；移出的是自己時 `isMember` 是 false、`myRole` 是 null。
  /// 回應裡沒有頻道（例如舊版後端的 `{ok: true}`）就回 null，不解析成空的頻道。
  Future<ChannelDetail?> removeMember(String id, String userId) async {
    final json = await _api.removeChannelMember(id, userId);
    return json['id'] is String ? ChannelDetail.fromJson(json) : null;
  }

  Future<ChannelRead> markRead(String id, {String? lastMessageId, String? threadId}) async =>
      ChannelRead.fromJson({
        'channelId': id,
        ...await _api.markChannelRead(id, lastMessageId: lastMessageId, threadId: threadId),
      });

  Future<List<WorkspaceMember>> workspaceMembers(String workspaceId) async =>
      _maps(await _api.getWorkspaceMembers(workspaceId)).map(WorkspaceMember.fromJson).toList();

  // ── 訊息 ──

  Future<ChatMessage> message(String id) async => ChatMessage.fromJson(await _api.getMessage(id));

  /// 頻道的主訊息，一律整理成舊到新。
  Future<List<ChatMessage>> channelMessages(String channelId, {String? before, String? around, int? limit}) async =>
      _sorted(await _api.getMessages(channelId, before: before, around: around, limit: limit));

  /// 討論串的回覆，舊到新。
  Future<List<ChatMessage>> threadMessages(String parentId, {String? before, int? limit}) async =>
      _sorted(await _api.getThread(parentId, before: before, limit: limit));

  /// 不信任回來的順序，自己排一次。
  static List<ChatMessage> _sorted(List<dynamic> list) =>
      _maps(list).map(ChatMessage.fromJson).toList()..sort(compareMessages);

  Future<ChatMessage> send({
    required String channelId,
    required String clientId,
    String? parentId,
    String? content,
    List<String> fileIds = const [],
    MessageType type = MessageType.text,
    Map<String, dynamic>? metadata,
  }) async =>
      ChatMessage.fromJson(await _api.createMessage({
        'channelId': channelId,
        'clientId': clientId,
        if (parentId != null) 'parentId': parentId,
        if (content != null && content.isNotEmpty) 'content': content,
        if (fileIds.isNotEmpty) 'fileIds': fileIds,
        if (type != MessageType.text) 'type': type.name,
        if (metadata != null) 'metadata': metadata,
      }));

  Future<ChatMessage> edit(String id, String content) async =>
      ChatMessage.fromJson(await _api.updateMessage(id, content));

  Future<void> delete(String id) => _api.deleteMessage(id);

  Future<List<Reaction>> react(String messageId, String emoji, {required bool add}) async {
    final json = add
        ? await _api.addMessageReaction(messageId, emoji)
        : await _api.removeMessageReaction(messageId, emoji);
    final event = ChatEvent.parse('reactionUpdated', {'messageId': messageId, ...json});
    return event is ReactionsChanged ? event.reactions : const [];
  }

  Future<void> setPinned(String id, {required bool pinned}) => pinned ? _api.pinMessage(id) : _api.unpinMessage(id);

  Future<List<ChatMessage>> pinnedMessages(String channelId) async => [
        for (final row in _maps(await _api.getPinnedMessages(channelId)))
          if (row['message'] is Map) ChatMessage.fromJson(Map<String, dynamic>.from(row['message'] as Map)),
      ];

  /// 頻道內搜尋，新到舊，含討論串裡的回覆。
  Future<List<ChatMessage>> search(String channelId, String query) async =>
      _maps(await _api.searchMessages(channelId, query)).map(ChatMessage.fromJson).toList();

  Future<void> forward({required List<String> channelIds, required String content}) =>
      _api.broadcastMessages(channelIds: channelIds, content: content);

  // ── 附件與白板 ──

  Future<ChatFile> upload({
    required String workspaceId,
    required String channelId,
    required String fileName,
    required List<int> bytes,
    void Function(int sent, int total)? onProgress,
    CancelToken? cancelToken,
  }) async =>
      ChatFile.fromJson(await _api.uploadFile(
        workspaceId: workspaceId,
        channelId: channelId,
        fileName: fileName,
        bytes: bytes,
        onSendProgress: onProgress,
        cancelToken: cancelToken,
      ));

  /// 新增白板，回它的 id。
  Future<String> createWhiteboard({required String workspaceId, required String title}) async {
    final json = await _api.createWhiteboard({'workspaceId': workspaceId, 'title': title});
    return json['id'] as String;
  }
}

/// 訊息的先後：時間，同時間再比編號（跟後端翻頁用的順序一致）。
int compareMessages(ChatMessage a, ChatMessage b) {
  final byTime = a.createdAt.compareTo(b.createdAt);
  return byTime != 0 ? byTime : a.id.compareTo(b.id);
}
