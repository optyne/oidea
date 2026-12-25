import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/api_client.dart';
import 'package:oidea/core/network/socket_service.dart';
import 'package:oidea/features/chat/models/chat_models.dart';
import 'package:oidea/features/chat/state/chat_scope.dart';

import 'sso_fakes.dart';

const meId = 'u-me';
const mingId = 'u-ming';
const huaId = 'u-hua';
const workspaceId = 'w1';

DioException httpError(int status, [Map<String, dynamic> body = const {}]) {
  final options = RequestOptions(path: '/');
  return DioException.badResponse(
    statusCode: status,
    requestOptions: options,
    response: Response(requestOptions: options, statusCode: status, data: body),
  );
}

DioException offlineError() =>
    DioException.connectionError(requestOptions: RequestOptions(path: '/'), reason: 'offline');

/// 記憶體裡的小後端：照規格的格式回資料，並透過假的 socket 推事件。
///
/// 每個接口在「呼叫的當下」就算好結果；[hold] 住的是回應送達的時間，
/// 用來排出「事件比回應先到」「舊的回應後到」這類順序。
class FakeChatServer extends Fake implements ApiClient {
  FakeChatServer() {
    addUser(meId, '陳我', username: 'me');
    addUser(mingId, '王小明', username: 'ming');
    addUser(huaId, '李小華', username: 'hua');
  }

  final FakeSocketService socket = FakeSocketService();
  final Map<String, Map<String, dynamic>> users = {};
  final Map<String, Map<String, dynamic>> channels = {};
  final List<Map<String, dynamic>> messages = [];
  final Map<String, Set<String>> pinned = {};
  final Map<String, Set<String>> _members = {};
  final Set<String> online = {meId};

  /// 每次呼叫記一筆，例如 `getMessages c1 before=m3`。
  final List<String> calls = [];
  final Map<String, List<Completer<void>>> _held = {};
  final Map<String, List<Object>> _failures = {};

  /// 連線斷掉時，後端推的事件收不到（也不會補送）。
  bool connected = true;

  /// 發訊息後要不要推 `newMessage`；關掉可以測「只有 REST 回應」。
  bool pushOwnMessages = true;

  DateTime now = DateTime.utc(2026, 12, 25, 1);
  int _seq = 0;

  String _tick() {
    now = now.add(const Duration(minutes: 1));
    return now.toIso8601String();
  }

  // ── 測試用的控制 ──

  /// 下一次呼叫 [method] 的回應先扣住，直到呼叫回傳的函式。
  void Function() hold(String method) {
    final gate = Completer<void>();
    _held.putIfAbsent(method, () => []).add(gate);
    return gate.complete;
  }

  /// 下一次呼叫 [method] 丟出 [error]。
  void failNext(String method, [Object? error]) =>
      _failures.putIfAbsent(method, () => []).add(error ?? offlineError());

  /// 一直回 503 的接口，拿掉才恢復。
  final Set<String> broken = {};

  int count(String prefix) => calls.where((c) => c == prefix || c.startsWith('$prefix ')).length;

  void push(String event, Map<String, dynamic> data) {
    if (connected) socket.dispatch(event, jsonDecode(jsonEncode(data)));
  }

  /// 重新連上，房間都進好了。
  void ready() {
    connected = true;
    socket.dispatch(SocketService.chatConnectedEvent, null);
    push('ready', {'userId': meId});
  }

  void disconnect() {
    connected = false;
    socket.dispatch(SocketService.chatDisconnectedEvent, null);
  }

  Map<String, dynamic> addUser(String id, String name, {String? username}) => users[id] = {
        'id': id,
        'username': username ?? id,
        'displayName': name,
        'avatarUrl': null,
      };

  void addChannel(
    String id, {
    String? name,
    String type = 'public',
    bool isDefault = false,
    Set<String> members = const {meId, mingId, huaId},
    String? description,
    String? topic,
    bool canManage = false,
  }) {
    _members[id] = {...members};
    channels[id] = {
      'id': id,
      'workspaceId': workspaceId,
      'name': name ?? id,
      'type': type,
      'description': description,
      'topic': topic,
      'icon': null,
      'isDefault': isDefault,
      'canManage': canManage,
      'createdAt': now.toIso8601String(),
      'updatedAt': now.toIso8601String(),
      'lastReadAt': null,
      'mentionCount': 0,
    };
  }

  /// 一般訊息，不推事件（畫面打開前就在那裡的）。
  Map<String, dynamic> seed(
    String channelId,
    String? content, {
    String from = mingId,
    String? parentId,
    String? clientId,
    String type = 'text',
    Map<String, dynamic>? metadata,
    List<Map<String, dynamic>> files = const [],
  }) {
    final m = {
      'id': 'm${(++_seq).toString().padLeft(5, '0')}',
      'channelId': channelId,
      'senderId': from,
      'parentId': parentId,
      'broadcastId': null,
      'clientId': clientId,
      'type': type,
      'content': content,
      'metadata': metadata,
      'editedAt': null,
      'createdAt': _tick(),
      'deletedAt': null,
      'reactions': <Map<String, dynamic>>[],
      'files': files,
    };
    messages.add(m);
    return m;
  }

  void seedMany(String channelId, int n, {String from = mingId, String prefix = '訊息', String? parentId}) {
    for (var i = 1; i <= n; i++) {
      seed(channelId, '$prefix $i', from: from, parentId: parentId);
    }
  }

  /// 別人剛發的訊息：存起來並推事件。
  Map<String, dynamic> post(
    String channelId,
    String content, {
    String from = mingId,
    String? parentId,
  }) {
    final m = seed(channelId, content, from: from, parentId: parentId);
    if (from != meId && content.contains('($meId)')) {
      channels[channelId]!['mentionCount'] = (channels[channelId]!['mentionCount'] as int) + 1;
    }
    _pushNew(m);
    return m;
  }

  void _pushNew(Map<String, dynamic> m) {
    final parentId = m['parentId'] as String?;
    push('newMessage', {
      ...dto(m),
      if (parentId != null) 'parentReplyCount': _repliesOf(parentId),
    });
  }

  int _repliesOf(String id) => messages.where((m) => m['parentId'] == id && m['deletedAt'] == null).length;

  Map<String, dynamic> find(String id) => messages.firstWhere(
        (m) => m['id'] == id,
        orElse: () => throw httpError(404, {'message': '訊息不存在'}),
      );

  /// 規格的 MessageDto。
  Map<String, dynamic> dto(Map<String, dynamic> m) => {
        ...m,
        'sender': users[m['senderId']],
        'pinned': pinned[m['channelId']]?.contains(m['id']) ?? false,
        '_count': {'replies': _repliesOf(m['id'] as String)},
      };

  bool _visible(Map<String, dynamic> m) => m['deletedAt'] == null || _repliesOf(m['id'] as String) > 0;

  List<Map<String, dynamic>> mainMessages(String channelId) =>
      [for (final m in messages) if (m['channelId'] == channelId && m['parentId'] == null && _visible(m)) m];

  /// 規格的 ChannelSummary。
  Map<String, dynamic> summary(String id) {
    final c = channels[id] ?? (throw httpError(404, {'message': '頻道不存在'}));
    final members = _members[id]!;
    final isMember = members.contains(meId);
    final main = mainMessages(id);
    final lastRead = c['lastReadAt'] as String?;
    final others = [for (final u in members) if (u != meId) {...users[u]!, 'online': online.contains(u)}];
    return {
      ...c,
      'displayName': c['type'] == 'dm' ? others.map((u) => u['displayName']).join('、') : c['name'],
      'dmUsers': c['type'] == 'dm' ? others : null,
      'isMember': isMember,
      'myRole': isMember ? 'member' : null,
      'memberCount': members.length,
      'lastMessageAt': main.isEmpty ? null : main.last['createdAt'],
      'unreadCount': !isMember
          ? 0
          : main
              .where((m) => m['senderId'] != meId && (lastRead == null || (m['createdAt'] as String).compareTo(lastRead) > 0))
              .length,
      // 還沒加入的公開頻道也收得到提及。
      'mentionCount': c['mentionCount'],
      '_count': {'members': members.length},
    };
  }

  Map<String, dynamic> detail(String id) => {
        ...summary(id),
        'members': [
          for (final u in _members[id]!)
            {
              'userId': u,
              'role': 'member',
              'joinedAt': now.toIso8601String(),
              'user': {...users[u]!, 'online': online.contains(u)},
            },
        ],
      };

  /// 當下算好結果，扣住的是送達時間；資料經過一次編碼，跟真的網路一樣不共用物件。
  Future<T> _reply<T>(String method, String detail, T Function() handle) async {
    calls.add(detail.isEmpty ? method : '$method $detail');
    final failure = broken.contains(method)
        ? httpError(503)
        : (_failures[method]?.isNotEmpty ?? false ? _failures[method]!.removeAt(0) : null);
    Object? result;
    Object? error = failure;
    if (failure == null) {
      try {
        result = jsonDecode(jsonEncode(handle()));
      } catch (e) {
        error = e;
      }
    }
    final gates = _held[method];
    if (gates != null && gates.isNotEmpty) await gates.removeAt(0).future;
    await Future<void>.value();
    if (error != null) throw error;
    return result as T;
  }

  // ── 接口 ──

  @override
  Future<Map<String, dynamic>> getMe() => _reply('getMe', '', () => {...users[meId]!, 'email': 'me@example.com'});

  /// 我的工作空間；清空就是還沒加入任何一個。
  final List<Map<String, dynamic>> workspaces = [
    {'id': workspaceId, 'name': '小公司', 'slug': 'co'},
  ];

  @override
  Future<List<dynamic>> getWorkspaces() => _reply('getWorkspaces', '', () => workspaces);

  /// 全站搜尋：只找訊息。命中的字用 `«…»` 包起來。
  @override
  Future<Map<String, dynamic>> search({required String workspaceId, required String query, int limit = 5}) => _reply(
        'search',
        query,
        () => {
          'query': query,
          'messages': [
            for (final m in messages.reversed)
              if ((m['content'] as String? ?? '').contains(query))
                {
                  'id': m['id'],
                  'channelId': m['channelId'],
                  // 私訊用對方的名字；沒有其他叫得出名字的人就是「私訊」。
                  'channelName': switch (summary(m['channelId'] as String)['displayName']) {
                    '' => '私訊',
                    final name => name,
                  },
                  'channelType': channels[m['channelId']]!['type'],
                  'parentId': m['parentId'],
                  'senderName': users[m['senderId']]!['displayName'],
                  'senderAvatar': null,
                  'snippet': (m['content'] as String).replaceAll(query, '«$query»'),
                  'createdAt': m['createdAt'],
                },
          ],
          'tasks': <dynamic>[],
          'pages': <dynamic>[],
          'files': <dynamic>[],
        },
      );

  @override
  Future<List<dynamic>> getChannels(String workspaceId) => _reply(
        'getChannels',
        '',
        () => <dynamic>[
          for (final e in channels.entries)
            if (e.value['workspaceId'] == workspaceId &&
                (e.value['type'] == 'public' || _members[e.key]!.contains(meId)))
              summary(e.key),
        ],
      );

  @override
  Future<Map<String, dynamic>> getChannel(String id) => _reply('getChannel', id, () => detail(id));

  @override
  Future<Map<String, dynamic>> createChannel(Map<String, dynamic> body) => _reply('createChannel', jsonEncode(body), () {
        final name = (body['name'] as String).trim();
        if (channels.values.any((c) => c['name'] == name)) {
          throw httpError(409, {'message': '已經有同名的頻道', 'code': 'channel_name_taken'});
        }
        final id = 'c-${channels.length + 1}';
        addChannel(
          id,
          name: name,
          type: body['type'] as String? ?? 'public',
          description: body['description'] as String?,
          members: {meId, ...?(body['memberIds'] as List?)?.cast<String>()},
          canManage: true,
        );
        return summary(id);
      });

  @override
  Future<Map<String, dynamic>> openDm(String workspaceId, List<String> userIds) =>
      _reply('openDm', userIds.join(','), () {
        final everyone = {meId, ...userIds};
        for (final id in channels.keys) {
          final members = _members[id]!;
          if (channels[id]!['type'] == 'dm' && members.length == everyone.length && members.containsAll(everyone)) {
            return summary(id);
          }
        }
        final id = 'd-${channels.length + 1}';
        addChannel(id, name: 'dm:$id', type: 'dm', members: everyone);
        return summary(id);
      });

  @override
  Future<Map<String, dynamic>> updateChannel(String id, Map<String, dynamic> body) =>
      _reply('updateChannel', '$id ${jsonEncode(body)}', () {
        channels[id]!.addAll(body);
        return summary(id);
      });

  @override
  Future<void> deleteChannel(String id) => _reply<Object?>('deleteChannel', id, () {
        channels.remove(id);
        return null;
      });

  @override
  Future<Map<String, dynamic>> joinChannel(String id) => _reply('joinChannel', id, () {
        _members[id]!.add(meId);
        return summary(id);
      });

  @override
  Future<void> leaveChannel(String id) => _reply<Object?>('leaveChannel', id, () {
        _members[id]!.remove(meId);
        return {'ok': true};
      });

  @override
  Future<Map<String, dynamic>> addChannelMembers(String id, List<String> userIds) =>
      _reply('addChannelMembers', '$id ${userIds.join(',')}', () {
        _members[id]!.addAll(userIds);
        return detail(id);
      });

  @override
  Future<Map<String, dynamic>> removeChannelMember(String id, String userId) =>
      _reply('removeChannelMember', '$id $userId', () {
        _members[id]!.remove(userId);
        // 一律回 ChannelDetail；移出的是自己時 isMember 是 false、myRole 是 null。
        return detail(id);
      });

  @override
  Future<Map<String, dynamic>> markChannelRead(String id, {String? lastMessageId, String? threadId}) => _reply(
        'markChannelRead',
        [id, if (lastMessageId != null) lastMessageId, if (threadId != null) 'thread=$threadId'].join(' '),
        () {
          final c = channels[id]!;
          if (lastMessageId != null) c['lastReadAt'] = find(lastMessageId)['createdAt'];
          c['mentionCount'] = 0;
          final s = summary(id);
          return {
            'channelId': id,
            'lastReadAt': s['lastReadAt'],
            'unreadCount': s['unreadCount'],
            'mentionCount': s['mentionCount'],
          };
        },
      );

  @override
  Future<Map<String, dynamic>> getMessage(String id) => _reply('getMessage', id, () => dto(find(id)));

  @override
  Future<List<dynamic>> getMessages(String channelId, {String? before, String? around, int? limit}) => _reply(
        'getMessages',
        [channelId, if (before != null) 'before=$before', if (around != null) 'around=$around'].join(' '),
        () {
          final all = mainMessages(channelId);
          final size = limit ?? 50;
          if (around != null) {
            final at = all.indexWhere((m) => m['id'] == around);
            if (at < 0) throw httpError(404, {'message': '訊息不存在'});
            final half = size ~/ 2;
            return all.sublist((at - half).clamp(0, all.length), (at + half).clamp(0, all.length)).reversed.map(dto).toList();
          }
          final end = before == null ? all.length : all.indexWhere((m) => m['id'] == before);
          return all.sublist((end - size).clamp(0, all.length), end).reversed.map(dto).toList();
        },
      );

  @override
  Future<List<dynamic>> getThread(String parentId, {String? before, int? limit}) => _reply(
        'getThread',
        [parentId, if (before != null) 'before=$before'].join(' '),
        () {
          final all = [for (final m in messages) if (m['parentId'] == parentId && m['deletedAt'] == null) m];
          final end = before == null ? all.length : all.indexWhere((m) => m['id'] == before);
          return all.sublist((end - (limit ?? 100)).clamp(0, all.length), end).map(dto).toList();
        },
      );

  @override
  Future<Map<String, dynamic>> createMessage(Map<String, dynamic> body) =>
      _reply('createMessage', '${body['content'] ?? body['type']}', () {
        final clientId = body['clientId'] as String?;
        final known = messages.where((m) => m['senderId'] == meId && m['clientId'] == clientId).firstOrNull;
        if (known != null) return dto(known);
        final m = seed(
          body['channelId'] as String,
          body['content'] as String?,
          from: meId,
          parentId: body['parentId'] as String?,
          clientId: clientId,
          type: body['type'] as String? ?? 'text',
          metadata: body['metadata'] as Map<String, dynamic>?,
          files: [
            for (final id in (body['fileIds'] as List? ?? const []))
              {'id': id, 'fileName': '$id.png', 'fileType': 'image/png', 'fileSize': 10, 'url': '/files/$id/content?exp=1&sig=x'},
          ],
        );
        if (pushOwnMessages) _pushNew(m);
        return dto(m);
      });

  @override
  Future<Map<String, dynamic>> updateMessage(String id, String content) => _reply('updateMessage', '$id $content', () {
        final m = find(id);
        m['content'] = content;
        m['editedAt'] = _tick();
        push('messageUpdated', dto(m));
        return dto(m);
      });

  @override
  Future<void> deleteMessage(String id) => _reply<Object?>('deleteMessage', id, () {
        remove(id);
        return null;
      });

  /// 刪掉一則並推事件。
  void remove(String id) {
    final m = find(id);
    m['deletedAt'] = _tick();
    m['content'] = null;
    final parentId = m['parentId'] as String?;
    push('messageDeleted', {
      'id': id,
      'channelId': m['channelId'],
      'parentId': parentId,
      'tombstone': _repliesOf(id) > 0,
      if (parentId != null) 'parentReplyCount': _repliesOf(parentId),
    });
  }

  Map<String, dynamic> react(String id, String emoji, {String by = mingId, bool add = true}) {
    final m = find(id);
    final reactions = m['reactions'] as List<Map<String, dynamic>>;
    reactions.removeWhere((r) => r['userId'] == by && r['emoji'] == emoji);
    if (add) reactions.add({'id': 'r${++_seq}', 'messageId': id, 'userId': by, 'emoji': emoji, 'createdAt': _tick()});
    final result = {'messageId': id, 'channelId': m['channelId'], 'parentId': m['parentId'], 'reactions': reactions};
    push('reactionUpdated', result);
    return result;
  }

  @override
  Future<Map<String, dynamic>> addMessageReaction(String messageId, String emoji) =>
      _reply('addMessageReaction', '$messageId $emoji', () => react(messageId, emoji, by: meId));

  @override
  Future<Map<String, dynamic>> removeMessageReaction(String messageId, String emoji) =>
      _reply('removeMessageReaction', '$messageId $emoji', () => react(messageId, emoji, by: meId, add: false));

  Future<void> _pin(String id, {required bool pin}) => _reply<Object?>(pin ? 'pinMessage' : 'unpinMessage', id, () {
        final channelId = find(id)['channelId'] as String;
        final set = pinned.putIfAbsent(channelId, () => {});
        pin ? set.add(id) : set.remove(id);
        push('pinUpdated', {'channelId': channelId, 'messageId': id, 'pinned': pin});
        return {'channelId': channelId, 'messageId': id, 'pinned': pin};
      });

  @override
  Future<void> pinMessage(String id) => _pin(id, pin: true);

  @override
  Future<void> unpinMessage(String id) => _pin(id, pin: false);

  @override
  Future<List<dynamic>> getPinnedMessages(String channelId) => _reply(
        'getPinnedMessages',
        channelId,
        () => [
          for (final id in pinned[channelId] ?? const <String>{}) {'messageId': id, 'message': dto(find(id))},
        ],
      );

  @override
  Future<List<dynamic>> searchMessages(String channelId, String query) => _reply(
        'searchMessages',
        '$channelId $query',
        () => [
          for (final m in messages.reversed)
            if (m['channelId'] == channelId && ((m['content'] as String?) ?? '').contains(query)) dto(m),
        ],
      );

  @override
  Future<Map<String, dynamic>> broadcastMessages({
    required List<String> channelIds,
    required String content,
    String type = 'text',
    Map<String, dynamic>? metadata,
  }) =>
      _reply('broadcastMessages', '${channelIds.join(',')} $content', () {
        final sent = [for (final id in channelIds) seed(id, content, from: meId)];
        sent.forEach(_pushNew);
        return {'broadcastId': 'b1', 'messages': sent.map(dto).toList()};
      });

  /// 我在工作空間裡的角色。
  String myRole = 'owner';

  @override
  Future<List<dynamic>> getWorkspaceMembers(String workspaceId) => _reply(
        'getWorkspaceMembers',
        '',
        () => [
          for (final u in users.values)
            {
              'workspaceId': workspaceId,
              'userId': u['id'],
              'role': u['id'] == meId ? myRole : 'member',
              'joinedAt': now.toIso8601String(),
              'online': online.contains(u['id']),
              'user': {...u, 'email': '${u['username']}@example.com'},
            },
        ],
      );

  @override
  Future<Map<String, dynamic>> createWhiteboard(Map<String, dynamic> body) =>
      _reply('createWhiteboard', '${body['title']}', () => {'id': 'wb-1', ...body});

  /// 上傳依檔名各自扣住或失敗：`hold('uploadFile a.png')`。
  @override
  Future<Map<String, dynamic>> uploadFile({
    required String workspaceId,
    required List<int> bytes,
    required String fileName,
    String? channelId,
    String? taskId,
    String? folderPath,
    void Function(int sent, int total)? onSendProgress,
    CancelToken? cancelToken,
  }) {
    onSendProgress?.call(bytes.length ~/ 2, bytes.length);
    final reply = _reply(
      'uploadFile $fileName',
      '',
      () => {
        'id': 'f-$fileName',
        'fileName': fileName,
        'fileType': fileName.endsWith('.png') ? 'image/png' : 'application/pdf',
        'fileSize': bytes.length,
        'channelId': channelId,
        'url': '/files/f-$fileName/content?exp=4102444800&sig=abc',
      },
    );
    if (cancelToken == null) return reply;
    return Future.any([reply, cancelToken.whenCancel.then((e) => throw e)]);
  }

  /// 單一檔案：每次都給一份還沒過期的簽章網址。
  @override
  Future<Map<String, dynamic>> getFile(String id) => _reply('getFile', id, () {
        final file = library.firstWhere((f) => f['id'] == id, orElse: () => throw httpError(404, {'message': '檔案不存在'}));
        return {...file, 'url': '/files/$id/content?exp=4102444800&sig=fresh'};
      });

  @override
  Future<void> deleteFile(String id) => _reply<Object?>('deleteFile', id, () {
        library.removeWhere((f) => f['id'] == id);
        return null;
      });

  /// 檔案庫：規格的 FileDto，加上 `uploader` 與 `channel`。
  final List<Map<String, dynamic>> library = [];

  Map<String, dynamic> addFile(String id, String name, String type, {String from = mingId, String? channelId}) {
    final file = {
      'id': id,
      'fileName': name,
      'fileType': type,
      'fileSize': 2048,
      'folderPath': null,
      'channelId': channelId,
      'uploaderId': from,
      'createdAt': _tick(),
      'url': '/files/$id/content?exp=4102444800&sig=abc',
      'uploader': users[from],
      'channel': channelId == null ? null : {'id': channelId, 'displayName': channels[channelId]!['name']},
    };
    library.insert(0, file);
    return file;
  }

  @override
  Future<Map<String, dynamic>> browseWorkspaceFiles(
    String workspaceId, {
    String type = 'all',
    String search = '',
    int limit = 50,
    int offset = 0,
    String? folderPath,
  }) =>
      _reply('browseWorkspaceFiles', '$type $search'.trim(), () {
        final items = [
          for (final f in library)
            if ((type == 'all' || (f['fileType'] as String).startsWith('$type/')) &&
                (f['fileName'] as String).contains(search))
              f,
        ];
        return {'items': items, 'total': items.length, 'limit': limit, 'offset': offset};
      });

  @override
  Future<List<dynamic>> listFileFolders(String workspaceId) => _reply('listFileFolders', '', () => <dynamic>[]);

  @override
  Future<List<dynamic>> getProjects(String workspaceId) => _reply(
        'getProjects',
        '',
        () => [
          {'id': 'p1', 'name': '官網改版'},
        ],
      );

  @override
  Future<Map<String, dynamic>> getProject(String id) => _reply(
        'getProject',
        id,
        () => {
          'id': id,
          'name': '官網改版',
          'columns': [
            {'id': 'col1', 'name': '待辦'},
            {'id': 'col2', 'name': '進行中'},
          ],
        },
      );

  @override
  Future<Map<String, dynamic>> getTask(String id) => _reply('getTask', id, () => {'id': id, 'projectId': 'p1'});

  @override
  Future<Map<String, dynamic>> convertMessageToTask(
    String messageId, {
    required String projectId,
    required String columnId,
    String? title,
    String? description,
    String? priority,
    String? dueDate,
    String? assigneeId,
  }) =>
      _reply('convertMessageToTask', '$messageId $projectId $columnId $title', () => {'id': 't1', 'projectId': projectId});

  @override
  Future<List<dynamic>> getNotifications({bool unreadOnly = false}) =>
      _reply('getNotifications', '', () => notifications);

  final List<Map<String, dynamic>> notifications = [];

  @override
  Future<Map<String, dynamic>> getUnreadCount() =>
      _reply('getUnreadCount', '', () => {'count': notifications.where((n) => n['read'] != true).length});

  @override
  Future<void> markNotificationRead(String id) => _reply<Object?>('markNotificationRead', id, () {
        for (final n in notifications) {
          if (n['id'] == id) n['read'] = true;
        }
        return null;
      });

  @override
  Future<void> markAllNotificationsRead() => _reply<Object?>('markAllNotificationsRead', '', () {
        for (final n in notifications) {
          n['read'] = true;
        }
        return null;
      });

  /// 加一則提到我的通知並推事件。
  void notifyMention(Map<String, dynamic> message, {String? title}) {
    final parentId = message['parentId'] as String?;
    final notification = {
      'id': 'n${notifications.length + 1}',
      'userId': meId,
      'type': 'mention',
      'title': title ?? '王小明 在 #${channels[message['channelId']]!['name']} 提到你',
      'content': message['content'],
      'link': '/chat/channel/${message['channelId']}?messageId=${message['id']}'
          '${parentId == null ? '' : '&thread=$parentId'}',
      'read': false,
      'createdAt': message['createdAt'],
    };
    notifications.insert(0, notification);
    push('notification', {
      'notification': notification,
      'unreadCount': notifications.where((n) => n['read'] != true).length,
    });
  }
}

/// 只有狀態層的測試用：不經過登入，直接指定是誰、在哪個工作空間。
List<Override> chatOverrides(FakeChatServer server) => [
      apiClientProvider.overrideWithValue(server),
      socketProvider.overrideWithValue(server.socket),
      chatScopeProvider.overrideWithValue((userId: meId, workspaceId: workspaceId)),
      chatMeProvider.overrideWithValue(const ChatUser(id: meId, displayName: '陳我', username: 'me')),
    ];

ProviderContainer chatContainer(FakeChatServer server, {List<Override> extra = const []}) {
  final container = ProviderContainer(overrides: [...chatOverrides(server), ...extra]);
  addTearDown(container.dispose);
  return container;
}

/// 讓排隊中的回應與事件都跑完。
Future<void> settle() => pumpEventQueue();
