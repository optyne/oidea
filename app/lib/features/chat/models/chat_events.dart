import 'chat_models.dart';

/// 後端推來的即時事件（規格第 5 節），解析成有型別的資料。
/// 事件名稱的清單在 `SocketService.chatEvents`。
sealed class ChatEvent {
  const ChatEvent();

  /// 這個事件講的是哪一則訊息；跟訊息無關的是 null。
  String? get messageId => null;

  /// 認不得的事件、或缺了編號的內容回 null，不影響其他事件。
  static ChatEvent? parse(String name, Object? data) {
    if (name == 'ready') return const SocketReady();
    if (data is! Map) return null;
    final json = Map<String, dynamic>.from(data);
    String text(String key) => json[key] is String ? json[key] as String : '';
    int? number(String key) => json[key] is num ? (json[key] as num).toInt() : null;
    final parentId = text('parentId').isEmpty ? null : text('parentId');

    switch (name) {
      case 'newMessage':
        final m = ChatMessage.fromJson(json);
        if (m.id.isEmpty || m.channelId.isEmpty) return null;
        return MessageCreated(m, parentReplyCount: number('parentReplyCount'));
      case 'messageUpdated':
        final m = ChatMessage.fromJson(json);
        return m.id.isEmpty ? null : MessageUpdated(m);
      case 'messageDeleted':
        if (text('id').isEmpty) return null;
        return MessageDeleted(
          id: text('id'),
          channelId: text('channelId'),
          parentId: parentId,
          tombstone: json['tombstone'] == true,
          parentReplyCount: number('parentReplyCount'),
        );
      case 'reactionUpdated':
        if (text('messageId').isEmpty) return null;
        return ReactionsChanged(
          messageId: text('messageId'),
          channelId: text('channelId'),
          parentId: parentId,
          reactions: [
            if (json['reactions'] is List)
              for (final r in json['reactions'] as List)
                if (r is Map) Reaction.fromJson(Map<String, dynamic>.from(r)),
          ],
        );
      case 'pinUpdated':
        if (text('messageId').isEmpty) return null;
        return PinChanged(messageId: text('messageId'), channelId: text('channelId'), pinned: json['pinned'] == true);
      case 'channelAdded':
        final c = Channel.fromJson(json);
        return c.id.isEmpty ? null : ChannelAdded(c);
      case 'channelUpdated':
        return text('id').isEmpty ? null : ChannelUpdated(text('id'), json);
      case 'channelRemoved':
        if (text('channelId').isEmpty) return null;
        return ChannelRemoved(text('channelId'), ChannelRemovedReason.parse(json['reason']));
      case 'channelRead':
        return text('channelId').isEmpty ? null : ChannelRead.fromJson(json);
      case 'notification':
        final n = json['notification'];
        return NotificationReceived(
          n is Map ? Map<String, dynamic>.from(n) : const {},
          unreadCount: number('unreadCount'),
        );
      case 'notificationsChanged':
        final count = number('unreadCount');
        return count == null ? null : NotificationsChanged(count);
      case 'workspaceRemoved':
        return text('workspaceId').isEmpty ? null : WorkspaceRemoved(text('workspaceId'));
      case 'presence':
        return text('userId').isEmpty ? null : PresenceChanged(text('userId'), online: json['online'] == true);
      case 'userTyping':
      case 'userStopTyping':
        if (text('userId').isEmpty || text('channelId').isEmpty) return null;
        return TypingChanged(
          userId: text('userId'),
          channelId: text('channelId'),
          displayName: text('displayName'),
          typing: name == 'userTyping',
        );
    }
    return null;
  }
}

/// 房間都進好了。連線中斷期間的事件不會補送，收到這個才重抓。
class SocketReady extends ChatEvent {
  const SocketReady();
}

class MessageCreated extends ChatEvent {
  const MessageCreated(this.message, {this.parentReplyCount});
  final ChatMessage message;

  /// 是回覆時才有：主訊息現在有幾則回覆。
  final int? parentReplyCount;

  @override
  String get messageId => message.id;
}

class MessageUpdated extends ChatEvent {
  const MessageUpdated(this.message);
  final ChatMessage message;

  @override
  String get messageId => message.id;
}

class MessageDeleted extends ChatEvent {
  const MessageDeleted({
    required this.id,
    required this.channelId,
    this.parentId,
    this.tombstone = false,
    this.parentReplyCount,
  });
  final String id;
  final String channelId;
  final String? parentId;

  /// 底下還有回覆：留空殼，不整則消失。
  final bool tombstone;
  final int? parentReplyCount;

  @override
  String get messageId => id;
}

class ReactionsChanged extends ChatEvent {
  const ReactionsChanged({required this.messageId, required this.channelId, this.parentId, required this.reactions});
  @override
  final String messageId;
  final String channelId;
  final String? parentId;
  final List<Reaction> reactions;
}

class PinChanged extends ChatEvent {
  const PinChanged({required this.messageId, required this.channelId, required this.pinned});
  @override
  final String messageId;
  final String channelId;
  final bool pinned;
}

class ChannelAdded extends ChatEvent {
  const ChannelAdded(this.channel);
  final Channel channel;
}

/// 頻道名稱、說明、主題或人數變了；只帶有變的欄位也可以。
class ChannelUpdated extends ChatEvent {
  const ChannelUpdated(this.id, this._json);
  final String id;
  final Map<String, dynamic> _json;

  Channel applyTo(Channel c) {
    final name = _json['name'];
    String? textOf(Object? v) => v is String && v.isNotEmpty ? v : null;
    return c.copyWith(
      name: name is String && !c.isDm ? name : null,
      displayName: name is String && !c.isDm ? name : null,
      description: _json.containsKey('description') ? () => textOf(_json['description']) : null,
      topic: _json.containsKey('topic') ? () => textOf(_json['topic']) : null,
      memberCount: _json['memberCount'] is num ? (_json['memberCount'] as num).toInt() : null,
    );
  }
}

enum ChannelRemovedReason {
  left,
  removed,
  deleted;

  static ChannelRemovedReason parse(Object? v) => values.asNameMap()[v] ?? ChannelRemovedReason.removed;
}

class ChannelRemoved extends ChatEvent {
  const ChannelRemoved(this.channelId, this.reason);
  final String channelId;
  final ChannelRemovedReason reason;
}

/// 已讀進度：自己在任何一個分頁讀過，每個分頁都會收到。
class ChannelRead extends ChatEvent {
  const ChannelRead({
    required this.channelId,
    this.lastReadAt,
    required this.unreadCount,
    required this.mentionCount,
  });

  factory ChannelRead.fromJson(Map<String, dynamic> json) => ChannelRead(
        channelId: json['channelId'] is String ? json['channelId'] as String : '',
        lastReadAt: json['lastReadAt'] is String ? DateTime.tryParse(json['lastReadAt'] as String)?.toUtc() : null,
        unreadCount: json['unreadCount'] is num ? (json['unreadCount'] as num).toInt() : 0,
        mentionCount: json['mentionCount'] is num ? (json['mentionCount'] as num).toInt() : 0,
      );

  final String channelId;
  final DateTime? lastReadAt;
  final int unreadCount;
  final int mentionCount;
}

/// 鈴鐺多了一則通知。
class NotificationReceived extends ChatEvent {
  const NotificationReceived(this.notification, {this.unreadCount});
  final Map<String, dynamic> notification;
  final int? unreadCount;
}

/// 鈴鐺的數字因為別的原因變了：在別的分頁標成已讀，或通知跟著被刪掉的訊息一起消失。
class NotificationsChanged extends ChatEvent {
  const NotificationsChanged(this.unreadCount);
  final int unreadCount;
}

/// 自己被移出（或離開了）這個工作空間。
class WorkspaceRemoved extends ChatEvent {
  const WorkspaceRemoved(this.workspaceId);
  final String workspaceId;
}

class PresenceChanged extends ChatEvent {
  const PresenceChanged(this.userId, {required this.online});
  final String userId;
  final bool online;
}

class TypingChanged extends ChatEvent {
  const TypingChanged({
    required this.userId,
    required this.channelId,
    required this.displayName,
    required this.typing,
  });
  final String userId;
  final String channelId;
  final String displayName;
  final bool typing;
}
