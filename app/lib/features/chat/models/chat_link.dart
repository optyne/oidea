import '../state/conversation.dart';

/// 聊天的網址：`/chat/channel/<頻道>?messageId=<訊息>&thread=<主訊息>`。
/// 通知、搜尋結果、複製連結都用這個格式，跟後端產生的一致。
String chatLink(String channelId, {String? messageId, String? threadId}) => Uri(
      path: '/chat/channel/$channelId',
      queryParameters: {
        if (messageId != null) 'messageId': messageId,
        if (threadId != null) 'thread': threadId,
      }.nullIfEmpty,
    ).toString();

extension on Map<String, String> {
  Map<String, String>? get nullIfEmpty => isEmpty ? null : this;
}

typedef ChatTarget = ({ConversationKey conversation, String? messageId});

/// 看得懂聊天連結就回要開哪一串、哪一則；不是聊天的連結回 null。
ChatTarget? parseChatLink(String? link) {
  final uri = link == null ? null : Uri.tryParse(link);
  if (uri == null) return null;
  final path = uri.pathSegments;
  if (path.length != 3 || path[0] != 'chat' || path[1] != 'channel' || path[2].isEmpty) return null;
  return (
    conversation: (channelId: path[2], threadId: uri.queryParameters['thread']),
    messageId: uri.queryParameters['messageId'],
  );
}
