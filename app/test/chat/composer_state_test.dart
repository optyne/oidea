import 'dart:typed_data';

import 'package:flutter/widgets.dart' show TextEditingValue, TextRange, TextSelection;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/auth/sso/sso_service.dart';
import 'package:oidea/features/chat/platform/page_host.dart';
import 'package:oidea/features/chat/state/composer.dart';
import 'package:oidea/features/chat/state/conversation.dart';
import 'package:oidea/features/files/file_links.dart';
import 'package:oidea/features/mentions/mention_text_controller.dart';

import '../support/chat_fakes.dart';

PickedFile _file(String name, {int size = 100}) => PickedFile(name: name, bytes: Uint8List(size));

void main() {
  group('草稿與附件', () {
    late FakeChatServer server;
    late ProviderContainer container;
    final c1 = channelKey('c1');
    final sent = <(String, List<String>)>[];

    setUp(() {
      sent.clear();
      server = FakeChatServer()
        ..addChannel('c1')
        ..addChannel('c2');
      container = chatContainer(server);
    });

    ComposerController composer([ConversationKey? key]) => container.read(composerProvider(key ?? c1).notifier);
    ComposerState state([ConversationKey? key]) => container.read(composerProvider(key ?? c1));
    bool submit() => composer().submit((text, files) => sent.add((text, files.map((f) => f.id).toList())));
    List<AttachmentStatus> statuses() => state().attachments.map((a) => a.status).toList();

    test('每串對話的草稿各自保留，討論串跟頻道也分開', () async {
      composer().text.text = '業務的草稿';
      composer(channelKey('c2')).text.text = '設計的草稿';
      composer((channelId: 'c1', threadId: 'm1')).text.text = '回覆的草稿';
      composer(channelKey('c2')).addFiles([_file('a.png')]);
      await settle();
      expect(composer().text.text, '業務的草稿');
      expect(state().attachments, isEmpty);
      expect(composer(channelKey('c2')).text.text, '設計的草稿');
      expect(composer((channelId: 'c1', threadId: 'm1')).text.text, '回覆的草稿');
    });

    test('超過上限的檔案不上傳，直接說明上限，也不能重試', () async {
      composer().addFiles([
        PickedFile(name: 'big.zip', bytes: Uint8List(maxUploadBytes + 1)),
        PickedFile(name: 'ok.zip', bytes: Uint8List(maxUploadBytes ~/ 1024)),
      ]);
      await settle();
      expect(statuses(), [AttachmentStatus.failed, AttachmentStatus.done]);
      expect(state().attachments.first.error, '檔案太大，上限是 50 MB');
      expect(state().attachments.first.canRetry, isFalse);
      expect(server.calls.where((c) => c.startsWith('uploadFile')), ['uploadFile ok.zip']);
    });

    test('後端說了上限（/auth/config 的 maxUploadBytes）就照後端的', () async {
      container = chatContainer(server, extra: [
        authConfigProvider.overrideWith(
          (ref) async => AuthConfig.fromJson({'sso': true, 'passwordLogin': false, 'maxUploadBytes': 2 * 1024 * 1024}),
        ),
      ]);
      composer();
      await settle();
      composer().addFiles([
        PickedFile(name: 'big.zip', bytes: Uint8List(2 * 1024 * 1024 + 1)),
        PickedFile(name: 'ok.zip', bytes: Uint8List(2 * 1024 * 1024)),
      ]);
      await settle();
      expect(statuses(), [AttachmentStatus.failed, AttachmentStatus.done]);
      expect(state().attachments.first.error, '檔案太大，上限是 2 MB');
      expect(server.calls.where((c) => c.startsWith('uploadFile')), ['uploadFile ok.zip']);
    });

    test('上限：後端沒說、說得不對就用預設的 50 MB', () {
      int? told(Object? v) => AuthConfig.fromJson({'maxUploadBytes': v}).maxUploadBytes;
      expect(told(10485760), 10485760);
      for (final bad in [null, 0, -1, '10485760']) {
        expect(told(bad), isNull, reason: '$bad');
      }
      expect(uploadTooLargeMessage(maxUploadBytes), isNull);
      expect(uploadTooLargeMessage(maxUploadBytes + 1), '檔案太大，上限是 50 MB');
      expect(uploadTooLargeMessage(1501, limit: 1500), '檔案太大，上限是 1.5 KB');
      expect(uploadTooLargeMessage(60 * 1024 * 1024, limit: 100 * 1024 * 1024), isNull);
    });

    test('三個一起上傳，一個失敗：其他的還在，失敗的可以單獨重試', () async {
      server.failNext('uploadFile b.pdf', httpError(500));
      composer().addFiles([_file('a.png'), _file('b.pdf'), _file('c.png')]);
      await settle();
      expect(statuses(), [AttachmentStatus.done, AttachmentStatus.failed, AttachmentStatus.done]);
      expect(state().attachments[1].error, '伺服器暫時無法處理，請稍後再試');

      expect(submit(), isFalse);
      expect(state().notice, '有附件沒有上傳成功，請重試或移除');

      composer().retry(state().attachments[1].id);
      await settle();
      expect(statuses(), everyElement(AttachmentStatus.done));
      expect(submit(), isTrue);
      expect(sent.single.$2, ['f-a.png', 'f-b.pdf', 'f-c.png']);
      expect(state().attachments, isEmpty);
    });

    test('失敗的可以單獨移除，剩下的照樣送', () async {
      server.failNext('uploadFile b.pdf', httpError(413, {'code': 'file_too_large', 'message': 'File too large'}));
      composer().addFiles([_file('a.png'), _file('b.pdf')]);
      await settle();
      expect(state().attachments[1].error, '檔案太大，沒辦法上傳');
      composer().remove(state().attachments[1].id);
      expect(submit(), isTrue);
      expect(sent.single.$2, ['f-a.png']);
      expect(server.count('deleteFile'), 0, reason: '沒傳上去的不用刪');
    });

    test('上傳中不能送出，說明原因；傳完就可以', () async {
      final release = server.hold('uploadFile a.png');
      composer().text.text = '看一下附件';
      composer().addFiles([_file('a.png')]);
      await settle();
      expect(statuses(), [AttachmentStatus.uploading]);
      expect(state().attachments.single.progress, 0.5);
      expect(submit(), isFalse);
      expect(state().notice, '附件還在上傳，傳完才能送出');
      expect(composer().text.text, '看一下附件', reason: '打好的字還在');

      release();
      await settle();
      expect(submit(), isTrue);
      expect(sent.single.$1, '看一下附件');
      expect(sent.single.$2, ['f-a.png']);
    });

    test('上傳中移除：不會再冒出來；剛好傳完的從伺服器刪掉', () async {
      server.hold('uploadFile a.png');
      composer().addFiles([_file('a.png'), _file('b.png')]);
      await settle();
      composer()
        ..remove(state().attachments[0].id)
        ..remove(state().attachments[0].id);
      await settle();
      expect(state().attachments, isEmpty);
      expect(server.calls.where((c) => c.startsWith('deleteFile')), ['deleteFile f-b.png']);
    });

    test('最多 10 個，一次最多傳 3 個；讀不到的檔案說明原因', () async {
      final releases = [for (var i = 0; i < 3; i++) server.hold('uploadFile $i.png')];
      composer().addFiles([for (var i = 0; i < 12; i++) _file('$i.png')]);
      await settle();
      expect(state().attachments, hasLength(10));
      expect(state().notice, '一則訊息最多 10 個附件，多的沒有加入');
      expect(statuses().where((s) => s == AttachmentStatus.uploading), hasLength(3));
      for (final release in releases) {
        release();
      }
      await settle();
      expect(statuses(), everyElement(AttachmentStatus.done));

      final other = composer(channelKey('c2'))..addFiles([const PickedFile(name: '資料夾', bytes: null)]);
      expect(other.state.attachments.single.error, contains('讀不到這個檔案'));
      expect(other.state.attachments.single.canRetry, isFalse);
    });

    test('只有空白不能送；太長說明上限', () {
      composer().text.text = '  \n  ';
      expect(submit(), isFalse);
      expect(state().notice, isNull);

      composer().text.text = '長' * 10001;
      expect(submit(), isFalse);
      expect(state().notice, contains('10000'));
      composer().text.text = '長' * 10000;
      expect(state().notice, isNull, reason: '改過內容，提示就收起來');
      expect(submit(), isTrue);
    });
  });

  group('提及的輸入', () {
    TextEditingValue typed(String text, {TextRange composing = TextRange.empty}) => TextEditingValue(
          text: text,
          selection: TextSelection.collapsed(offset: text.length),
          composing: composing,
        );

    test('畫面看到 @名稱，送出的是帶 id 的寫法', () {
      final c = MentionTextController()..value = typed('請@王');
      expect(c.query?.text, '王');
      c.pick(c.query!, id: 'u-ming', name: '王小明');
      expect(c.text, '請@王小明 ');
      expect(c.markup, '請@[王小明](u-ming) ');
      expect(c.query, isNull);
    });

    test('名字一長一短、同名的兩個人都分得清楚', () {
      final c = MentionTextController();
      void add(String id, String name, String username) {
        c.value = typed('${c.text}@');
        c.pick(c.query!, id: id, name: name, username: username);
      }

      add('u1', '王小', 'a');
      add('u2', '王小明', 'b');
      add('u3', '王小明', 'c');
      expect(c.text, '@王小 @王小明 @王小明(c) ');
      expect(c.markup, '@[王小](u1) @[王小明](u2) @[王小明(c)](u3) ');
    });

    test('改掉名字的一部分就只是文字', () {
      final c = MentionTextController()..value = typed('@王');
      c.pick(c.query!, id: 'u-ming', name: '王小明');
      c.value = typed('@王小');
      expect(c.markup, '@王小');
    });

    test('載入舊訊息再存，內容不變', () {
      const original = '@[王小明](u-ming) 跟 @[所有人](all) 說 @ming';
      final c = MentionTextController(markup: original);
      expect(c.text, '@王小明 跟 @所有人 說 @ming');
      expect(c.markup, original);
    });

    test('電子郵件不是提及；選字中的部分不當成搜尋的字', () {
      final c = MentionTextController()..value = typed('寄到 ming@');
      expect(c.query, isNull);
      c.value = typed('@ㄨㄤˊ', composing: const TextRange(start: 1, end: 4));
      expect(c.query?.text, '');
      c.value = typed('@王 小');
      expect(c.query, isNull);
    });
  });
}
