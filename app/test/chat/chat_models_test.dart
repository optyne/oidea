import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/network/socket_service.dart';
import 'package:oidea/features/chat/models/chat_events.dart';
import 'package:oidea/features/chat/models/chat_models.dart';
import 'package:oidea/features/files/file_links.dart';
import 'package:oidea/features/mentions/mention_markup.dart';

void main() {
  group('資料解析', () {
    test('頻道：私訊用對方的名字，頻道用 #名稱', () {
      final dm = Channel.fromJson({
        'id': 'd1',
        'workspaceId': 'w',
        'name': 'dm:abc',
        'type': 'dm',
        'displayName': '王小明、李小華',
        'dmUsers': [
          {'id': 'u1', 'username': 'ming', 'displayName': '王小明', 'avatarUrl': null, 'online': true},
          {'id': 'u2', 'username': 'hua', 'displayName': '李小華', 'avatarUrl': null, 'online': false},
        ],
        'isMember': true,
        'unreadCount': 2,
        'mentionCount': 1,
        'lastMessageAt': '2026-12-25T02:00:00.000Z',
      });
      expect(dm.title, '王小明、李小華');
      expect(dm.dmUsers.map((u) => u.online), [true, false]);
      expect(dm.lastMessageAt, DateTime.utc(2026, 12, 25, 2));

      final channel = Channel.fromJson({'id': 'c1', 'workspaceId': 'w', 'name': '業務', 'type': 'private'});
      expect(channel.title, '#業務');
      expect(channel.displayName, '業務', reason: '後端沒給 displayName 時退回名稱');
      expect(channel.type, ChannelType.private);
      expect(channel.unreadCount, 0);
    });

    test('訊息：型別不符或缺欄位也不會丟例外', () {
      final m = ChatMessage.fromJson({
        'id': 'm1',
        'channelId': 'c1',
        'senderId': 'u1',
        'content': 42,
        'createdAt': 'not a date',
        'reactions': 'oops',
        'files': [null, 'x', {'id': 'f1'}],
        '_count': null,
        'type': 'somethingNew',
      });
      expect(m.sender.id, 'u1');
      expect(m.sender.displayName, '未知的使用者');
      expect(m.content, isNull);
      expect(m.type, MessageType.text);
      expect(m.reactions, isEmpty);
      expect(m.files.single.fileName, '未命名的檔案');
      expect(m.replyCount, 0);
    });

    test('舊訊息只剩檔名：顯示檔名，不當成附件', () {
      final old = ChatMessage.fromJson({
        'id': 'm1',
        'channelId': 'c1',
        'senderId': 'u1',
        'type': 'file',
        'createdAt': '2026-01-01T00:00:00Z',
        'metadata': {'url': 'http://minio/old.pdf', 'fileName': '報價單.pdf'},
        'files': [],
      });
      expect(old.legacyFileName, '報價單.pdf');
      expect(old.files, isEmpty);
    });

    test('表情收成一顆一顆，順序照第一次出現', () {
      final groups = ReactionGroup.group(const [
        Reaction(userId: 'a', emoji: '👍'),
        Reaction(userId: 'b', emoji: '🎉'),
        Reaction(userId: 'b', emoji: '👍'),
        Reaction(userId: 'b', emoji: '👍'),
      ]);
      expect(groups.map((g) => '${g.emoji}${g.count}'), ['👍2', '🎉1']);
      expect(groups.first.includes('a'), isTrue);
      expect(groups.last.includes('a'), isFalse);
    });

    test('純文字：提及變回 @名稱，附件與白板說得出是什麼', () {
      ChatMessage message(Map<String, dynamic> json) =>
          ChatMessage.fromJson({'id': 'm', 'channelId': 'c', 'senderId': 'u', 'createdAt': '2026-01-01T00:00:00Z', ...json});
      expect(message({'content': '@[王小明](u1) 早安'}).plainText, '@王小明 早安');
      expect(
        message({
          'type': 'whiteboard',
          'metadata': {'whiteboardId': 'wb1', 'title': '架構討論'},
        }).plainText,
        '白板「架構討論」',
      );
      expect(message({'files': [{'id': 'f', 'fileName': 'a.png'}]}).plainText, '檔案「a.png」');
      expect(message({'content': 'x', 'deletedAt': '2026-01-01T00:00:00Z'}).plainText, '此訊息已刪除');
    });
  });

  group('提及', () {
    test('名字裡的中括號會破壞格式，要拿掉', () {
      expect(mentionMarkup('王[業務]小明', 'u1'), '@[王業務小明](u1)');
      expect(mentionMarkup('[]', 'u1'), '@[成員](u1)');
    });

    test('提到我：精確標記、所有人、舊式 @帳號', () {
      bool me(String text) => mentionsMe(text, userId: 'u1', username: 'ming');
      expect(me('@[王小明](u1) 看一下'), isTrue);
      expect(me('@[所有人](all) 開會'), isTrue);
      expect(me('hi @ming'), isTrue);
      expect(me('@[別人](u2) 看一下'), isFalse);
      expect(me('@[ming](u2) 看一下'), isFalse, reason: '顯示名稱剛好等於我的帳號，不是在提我');
      expect(me('hi @mingming'), isFalse);
      expect(mentionsMe(null, userId: 'u1'), isFalse);
    });

    test('舊式 @帳號 跟後端同一套規則：email 與網址不算，帳號可以有點與連字號，句尾標點不算', () {
      expect(legacyMentionNames('寄到 bob@company.com'), isEmpty);
      expect(legacyMentionNames('看 https://x.test/@ming 或 a/@ming、a+@ming、a-@ming、a.@ming'), isEmpty);
      expect(legacyMentionNames('@john.doe 你好'), {'john.doe'});
      expect(legacyMentionNames('問 @amy. 還有 @mary-ann- 跟（@bob）'), {'amy', 'mary-ann', 'bob'});
      expect(legacyMentionNames('@a @b. @@ok @[ming](u2)'), {'ok'}, reason: '不到兩個字的不算');
      expect(legacyMentionNames('@${'a' * 40}'), {'a' * 32});

      expect(mentionsMe('寄到 bob@company.com', userId: 'u1', username: 'company.com'), isFalse);
      expect(mentionsMe('寄到 bob@ming.tw', userId: 'u1', username: 'ming'), isFalse);
      expect(mentionsMe('@john.doe 你好', userId: 'u1', username: 'john.doe'), isTrue);
      expect(mentionsMe('@john.doe 你好', userId: 'u1', username: 'john'), isFalse);
      expect(mentionsMe('好了 @ming.', userId: 'u1', username: 'ming'), isTrue);
    });
  });

  group('即時事件', () {
    const message = {'id': 'm1', 'channelId': 'c1', 'senderId': 'u1', 'createdAt': '2026-12-25T00:00:00Z'};
    const samples = <String, Object?>{
      'ready': {'userId': 'me'},
      'newMessage': message,
      'messageUpdated': message,
      'messageDeleted': {'id': 'm1', 'channelId': 'c1', 'parentId': null, 'tombstone': true},
      'reactionUpdated': {'messageId': 'm1', 'channelId': 'c1', 'parentId': null, 'reactions': []},
      'pinUpdated': {'channelId': 'c1', 'messageId': 'm1', 'pinned': true},
      'channelAdded': {'id': 'c1', 'workspaceId': 'w', 'name': 'x', 'type': 'public'},
      'channelUpdated': {'id': 'c1', 'name': 'x', 'description': null, 'topic': null, 'memberCount': 3},
      'channelRemoved': {'channelId': 'c1', 'reason': 'removed'},
      'channelRead': {'channelId': 'c1', 'lastReadAt': '2026-12-25T00:00:00Z', 'unreadCount': 0, 'mentionCount': 0},
      'notification': {
        'notification': {'id': 'n1', 'type': 'mention'},
        'unreadCount': 1,
      },
      'notificationsChanged': {'unreadCount': 2},
      'workspaceRemoved': {'workspaceId': 'w'},
      'presence': {'userId': 'u1', 'online': true},
      'userTyping': {'userId': 'u1', 'displayName': '王小明', 'channelId': 'c1'},
      'userStopTyping': {'userId': 'u1', 'channelId': 'c1'},
    };

    test('跟 socket 註冊的每一種事件都解析得出來', () {
      expect(samples.keys, unorderedEquals(SocketService.chatEvents));
      for (final name in SocketService.chatEvents) {
        expect(ChatEvent.parse(name, samples[name]), isNotNull, reason: name);
      }
    });

    test('內容不對就當作沒收到，不丟例外', () {
      for (final name in SocketService.chatEvents.where((n) => n != 'ready')) {
        expect(() => ChatEvent.parse(name, null), returnsNormally, reason: name);
        expect(() => ChatEvent.parse(name, 'text'), returnsNormally, reason: name);
        expect(() => ChatEvent.parse(name, <String, dynamic>{}), returnsNormally, reason: name);
      }
      expect(ChatEvent.parse('newMessage', <String, dynamic>{}), isNull);
      expect(ChatEvent.parse('somethingElse', {'id': 'x'}), isNull);
      expect(ChatEvent.parse('notificationsChanged', <String, dynamic>{}), isNull);
      expect(ChatEvent.parse('workspaceRemoved', <String, dynamic>{}), isNull);
      expect((ChatEvent.parse('notificationsChanged', {'unreadCount': 0}) as NotificationsChanged).unreadCount, 0);
      expect((ChatEvent.parse('workspaceRemoved', {'workspaceId': 'w1'}) as WorkspaceRemoved).workspaceId, 'w1');
    });

    test('頻道更新：清空說明是清空，沒帶的欄位不動', () {
      const channel = Channel(
        id: 'c1',
        workspaceId: 'w',
        name: 'a',
        displayName: 'a',
        description: '舊說明',
        topic: '舊主題',
        memberCount: 2,
      );
      final cleared = ChatEvent.parse('channelUpdated', {'id': 'c1', 'name': 'b', 'description': null}) as ChannelUpdated;
      final after = cleared.applyTo(channel);
      expect(after.name, 'b');
      expect(after.displayName, 'b');
      expect(after.description, isNull);
      expect(after.topic, '舊主題');
      expect(after.memberCount, 2);
    });

    test('私訊的名字是對方的名字，不會被頻道更新改掉', () {
      const dm = Channel(id: 'd1', workspaceId: 'w', name: 'dm:x', displayName: '王小明', type: ChannelType.dm);
      final event = ChatEvent.parse('channelUpdated', {'id': 'd1', 'name': 'dm:x', 'memberCount': 2}) as ChannelUpdated;
      expect(event.applyTo(dm).displayName, '王小明');
    });
  });

  group('檔案網址', () {
    test('只有這幾種圖片直接預覽，SVG 不行', () {
      expect(isPreviewableImage('image/png'), isTrue);
      expect(isPreviewableImage('image/webp'), isTrue);
      expect(isPreviewableImage('image/svg+xml'), isFalse);
      expect(isPreviewableImage('application/pdf'), isFalse);
    });

    test('相對的簽章網址補成完整網址，下載多帶一個參數', () {
      const signed = '/files/f1/content?exp=1800000000&sig=abc';
      expect(fileOpenUrl(signed), endsWith('/api/files/f1/content?exp=1800000000&sig=abc'));
      expect(fileOpenUrl(signed), startsWith('http'));
      expect(fileDownloadUrl(signed), endsWith('&sig=abc&download=1'));
      expect(fileOpenUrl(null), isNull);
      expect(fileDownloadUrl(null), isNull);
    });

    test('看得出簽章到期了沒', () {
      const url = '/files/f1/content?exp=1000&sig=abc';
      expect(isFileUrlExpired(url, now: DateTime.fromMillisecondsSinceEpoch(999000)), isFalse);
      expect(isFileUrlExpired(url, now: DateTime.fromMillisecondsSinceEpoch(1000000)), isTrue);
      expect(isFileUrlExpired('/files/f1/content'), isFalse);
    });
  });
}
