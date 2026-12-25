import 'package:flutter/foundation.dart' show immutable;

import '../../mentions/mention_markup.dart';

/// 聊天的資料類別。欄位照規格第 4 節
/// （docs/superpowers/specs/2026-12-25-internal-chat-design.md）。
///
/// 解析一律容忍缺欄位或型別不符：後端少給一欄，畫面少一個細節，不可以整頁壞掉。

String _text(Object? v) => v is String ? v : '';
String? _textOrNull(Object? v) => v is String && v.isNotEmpty ? v : null;
int _count(Object? v) => v is num ? v.toInt() : 0;
DateTime? _time(Object? v) => v is String ? DateTime.tryParse(v)?.toUtc() : null;
Map<String, dynamic>? _object(Object? v) => v is Map ? Map<String, dynamic>.from(v) : null;

List<T> _objects<T>(Object? v, T Function(Map<String, dynamic> json) parse) => [
      if (v is List)
        for (final e in v)
          if (e is Map) parse(Map<String, dynamic>.from(e)),
    ];

final _epoch = DateTime.fromMillisecondsSinceEpoch(0, isUtc: true);

/// 規格的 UserBrief，加上（有給時的）是否在線上。
@immutable
class ChatUser {
  const ChatUser({
    required this.id,
    required this.displayName,
    this.username = '',
    this.avatarUrl,
    this.online = false,
  });

  factory ChatUser.fromJson(Map<String, dynamic> json) => ChatUser(
        id: _text(json['id']),
        username: _text(json['username']),
        displayName: _textOrNull(json['displayName']) ?? _textOrNull(json['username']) ?? '未知的使用者',
        avatarUrl: _textOrNull(json['avatarUrl']),
        online: json['online'] == true,
      );

  final String id;
  final String username;
  final String displayName;
  final String? avatarUrl;
  final bool online;
}

enum ChannelType {
  public,
  private,
  dm;

  static ChannelType parse(Object? v) => switch (v) {
        'private' => ChannelType.private,
        'dm' => ChannelType.dm,
        _ => ChannelType.public,
      };
}

/// 規格的 ChannelSummary。
@immutable
class Channel {
  const Channel({
    required this.id,
    required this.workspaceId,
    required this.name,
    required this.displayName,
    this.type = ChannelType.public,
    this.description,
    this.topic,
    this.isDefault = false,
    this.dmUsers = const [],
    this.isMember = true,
    this.canManage = false,
    this.memberCount = 0,
    this.createdAt,
    this.lastReadAt,
    this.lastMessageAt,
    this.unreadCount = 0,
    this.mentionCount = 0,
  });

  factory Channel.fromJson(Map<String, dynamic> json) {
    final name = _text(json['name']);
    return Channel(
      id: _text(json['id']),
      workspaceId: _text(json['workspaceId']),
      name: name,
      displayName: _textOrNull(json['displayName']) ?? name,
      type: ChannelType.parse(json['type']),
      description: _textOrNull(json['description']),
      topic: _textOrNull(json['topic']),
      isDefault: json['isDefault'] == true,
      dmUsers: _objects(json['dmUsers'], ChatUser.fromJson),
      isMember: json['isMember'] != false,
      canManage: json['canManage'] == true,
      memberCount: _count(json['memberCount']),
      createdAt: _time(json['createdAt']),
      lastReadAt: _time(json['lastReadAt']),
      lastMessageAt: _time(json['lastMessageAt']),
      unreadCount: _count(json['unreadCount']),
      mentionCount: _count(json['mentionCount']),
    );
  }

  final String id;
  final String workspaceId;
  final String name;

  /// 公開、私人頻道 = [name]；私訊 = 其他人的名字。
  final String displayName;
  final ChannelType type;
  final String? description;
  final String? topic;

  /// 「全公司」：不能離開、不能刪除。
  final bool isDefault;

  /// 私訊才有：自己以外的人。
  final List<ChatUser> dmUsers;
  final bool isMember;
  final bool canManage;
  final int memberCount;
  final DateTime? createdAt;
  final DateTime? lastReadAt;

  /// 最後一則主訊息的時間（不含回覆、不含已刪除）。
  final DateTime? lastMessageAt;

  /// 別人發的、還沒讀的主訊息數。
  final int unreadCount;

  /// 還沒讀的提及，含討論串裡的。
  final int mentionCount;

  bool get isDm => type == ChannelType.dm;
  bool get hasUnread => unreadCount > 0 || mentionCount > 0;

  /// 排序用：最後有訊息的時間，還沒有訊息就看什麼時候建立的。
  DateTime get lastActivity => lastMessageAt ?? createdAt ?? _epoch;

  /// 句子裡用的稱呼：頻道是 `#名稱`，私訊是對方的名字。
  String get title => isDm ? displayName : '#$name';

  Channel copyWith({
    String? name,
    String? displayName,
    String? Function()? description,
    String? Function()? topic,
    bool? isMember,
    bool? canManage,
    int? memberCount,
    DateTime? lastReadAt,
    DateTime? lastMessageAt,
    int? unreadCount,
    int? mentionCount,
  }) =>
      Channel(
        id: id,
        workspaceId: workspaceId,
        name: name ?? this.name,
        displayName: displayName ?? this.displayName,
        type: type,
        description: description == null ? this.description : description(),
        topic: topic == null ? this.topic : topic(),
        isDefault: isDefault,
        dmUsers: dmUsers,
        isMember: isMember ?? this.isMember,
        canManage: canManage ?? this.canManage,
        memberCount: memberCount ?? this.memberCount,
        createdAt: createdAt,
        lastReadAt: lastReadAt ?? this.lastReadAt,
        lastMessageAt: lastMessageAt ?? this.lastMessageAt,
        unreadCount: unreadCount ?? this.unreadCount,
        mentionCount: mentionCount ?? this.mentionCount,
      );
}

@immutable
class ChannelMember {
  const ChannelMember({required this.user, this.isAdmin = false});

  factory ChannelMember.fromJson(Map<String, dynamic> json) => ChannelMember(
        user: ChatUser.fromJson({'id': json['userId'], ...?_object(json['user'])}),
        isAdmin: json['role'] == 'admin',
      );

  final ChatUser user;
  final bool isAdmin;
}

/// 規格的 ChannelDetail：頻道加上成員名單。
@immutable
class ChannelDetail {
  const ChannelDetail({required this.channel, required this.members});

  factory ChannelDetail.fromJson(Map<String, dynamic> json) => ChannelDetail(
        channel: Channel.fromJson(json),
        members: _objects(json['members'], ChannelMember.fromJson),
      );

  final Channel channel;
  final List<ChannelMember> members;
}

/// 工作空間成員（選人、提及用）。
@immutable
class WorkspaceMember {
  const WorkspaceMember({required this.user, this.role = 'member'});

  factory WorkspaceMember.fromJson(Map<String, dynamic> json) {
    final user = _object(json['user']);
    return WorkspaceMember(
      user: ChatUser.fromJson({
        'id': json['userId'],
        ...?user,
        'online': json['online'] ?? user?['online'],
      }),
      role: _textOrNull(json['role']) ?? 'member',
    );
  }

  final ChatUser user;
  final String role;
}

@immutable
class Reaction {
  const Reaction({required this.userId, required this.emoji});

  factory Reaction.fromJson(Map<String, dynamic> json) =>
      Reaction(userId: _text(json['userId']), emoji: _text(json['emoji']));

  final String userId;
  final String emoji;
}

/// 同一個表情收成一顆，依第一次出現的順序排。
@immutable
class ReactionGroup {
  const ReactionGroup(this.emoji, this.userIds);

  final String emoji;
  final List<String> userIds;

  int get count => userIds.length;
  bool includes(String? userId) => userIds.contains(userId);

  static List<ReactionGroup> group(List<Reaction> reactions) {
    final byEmoji = <String, List<String>>{};
    for (final r in reactions) {
      if (r.emoji.isEmpty) continue;
      final users = byEmoji.putIfAbsent(r.emoji, () => []);
      if (!users.contains(r.userId)) users.add(r.userId);
    }
    return [for (final e in byEmoji.entries) ReactionGroup(e.key, e.value)];
  }
}

/// 規格的 FileDto。
@immutable
class ChatFile {
  const ChatFile({required this.id, required this.fileName, this.fileType = '', this.fileSize = 0, this.url});

  factory ChatFile.fromJson(Map<String, dynamic> json) => ChatFile(
        id: _text(json['id']),
        fileName: _textOrNull(json['fileName']) ?? '未命名的檔案',
        fileType: _text(json['fileType']),
        fileSize: _count(json['fileSize']),
        url: _textOrNull(json['url']),
      );

  final String id;
  final String fileName;
  final String fileType;
  final int fileSize;

  /// 相對於 `/api` 的簽章網址，用之前要經過 `fileOpenUrl`／`fileDownloadUrl`。
  final String? url;
}

enum MessageType {
  text,
  image,
  file,
  whiteboard,
  system;

  static MessageType parse(Object? v) => values.asNameMap()[v] ?? MessageType.text;
}

/// 自己發的訊息送到哪了。後端給的一律是 [sent]。
enum SendStatus { sent, sending, failed }

/// 規格的 MessageDto，加上只存在前端的送出狀態。
@immutable
class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.channelId,
    required this.sender,
    required this.createdAt,
    this.parentId,
    this.clientId,
    this.type = MessageType.text,
    this.content,
    this.metadata,
    this.editedAt,
    this.deletedAt,
    this.reactions = const [],
    this.files = const [],
    this.pinned = false,
    this.replyCount = 0,
    this.status = SendStatus.sent,
    this.sendError,
  });

  factory ChatMessage.fromJson(Map<String, dynamic> json) => ChatMessage(
        id: _text(json['id']),
        channelId: _text(json['channelId']),
        sender: ChatUser.fromJson({'id': json['senderId'], ...?_object(json['sender'])}),
        createdAt: _time(json['createdAt']) ?? _epoch,
        parentId: _textOrNull(json['parentId']),
        clientId: _textOrNull(json['clientId']),
        type: MessageType.parse(json['type']),
        content: _textOrNull(json['content']),
        metadata: _object(json['metadata']),
        editedAt: _time(json['editedAt']),
        deletedAt: _time(json['deletedAt']),
        reactions: _objects(json['reactions'], Reaction.fromJson),
        files: _objects(json['files'], ChatFile.fromJson),
        pinned: json['pinned'] == true,
        replyCount: _count(_object(json['_count'])?['replies']),
      );

  /// 還沒得到後端編號的訊息，用 `local:<clientId>` 當臨時編號。
  static String localId(String clientId) => 'local:$clientId';

  final String id;
  final String channelId;
  final ChatUser sender;
  final DateTime createdAt;

  /// 有值就是討論串裡的回覆。
  final String? parentId;

  /// 自己產生的編號：重送、REST 回應與即時事件都靠它合併成同一則。
  final String? clientId;
  final MessageType type;
  final String? content;
  final Map<String, dynamic>? metadata;
  final DateTime? editedAt;
  final DateTime? deletedAt;
  final List<Reaction> reactions;
  final List<ChatFile> files;
  final bool pinned;
  final int replyCount;
  final SendStatus status;

  /// 送出失敗的原因（給人看的文字）。
  final String? sendError;

  bool get isReply => parentId != null;
  bool get isDeleted => deletedAt != null;
  bool get isLocal => status != SendStatus.sent;

  String? get whiteboardId => type == MessageType.whiteboard ? _textOrNull(metadata?['whiteboardId']) : null;
  String get whiteboardTitle => _textOrNull(metadata?['title']) ?? '未命名的白板';

  /// 卡片指的那塊白板已經被刪掉了（後端在 metadata 記 `deleted: true`）。
  bool get whiteboardDeleted => metadata?['deleted'] == true;

  /// 舊訊息的附件只剩檔名（檔案已連不到），顯示成不能點的文字。
  String? get legacyFileName {
    if (files.isNotEmpty || _textOrNull(metadata?['url']) == null) return null;
    return _textOrNull(metadata?['fileName']) ?? '附件';
  }

  /// 沒有格式記號的文字：讀屏、桌面通知、複製、預覽用。
  String get plainText {
    if (isDeleted) return '此訊息已刪除';
    final parts = <String>[
      if (content != null) plainMentions(content!),
      if (whiteboardId != null) '白板「$whiteboardTitle」',
      for (final f in files) '檔案「${f.fileName}」',
      if (legacyFileName != null) '檔案「$legacyFileName」',
    ];
    return parts.join('，');
  }

  ChatMessage copyWith({
    String? Function()? content,
    DateTime? editedAt,
    DateTime? deletedAt,
    List<Reaction>? reactions,
    List<ChatFile>? files,
    bool? pinned,
    int? replyCount,
    SendStatus? status,
    String? Function()? sendError,
  }) =>
      ChatMessage(
        id: id,
        channelId: channelId,
        sender: sender,
        createdAt: createdAt,
        parentId: parentId,
        clientId: clientId,
        type: type,
        content: content == null ? this.content : content(),
        metadata: metadata,
        editedAt: editedAt ?? this.editedAt,
        deletedAt: deletedAt ?? this.deletedAt,
        reactions: reactions ?? this.reactions,
        files: files ?? this.files,
        pinned: pinned ?? this.pinned,
        replyCount: replyCount ?? this.replyCount,
        status: status ?? this.status,
        sendError: sendError == null ? this.sendError : sendError(),
      );
}
