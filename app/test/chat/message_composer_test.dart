import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/chat/platform/page_host.dart';
import 'package:oidea/features/chat/platform/pick_files.dart';
import 'package:oidea/features/chat/presentation/widgets/message_composer.dart';
import 'package:oidea/features/chat/state/composer.dart';
import 'package:oidea/features/chat/state/conversation.dart';

import '../support/chat_fakes.dart';
import '../support/chat_widget.dart';

/// 電腦上的行為（Enter 送出）；測試預設的平台是手機。
final desktop = TargetPlatformVariant.only(TargetPlatform.windows);

void main() {
  final key = channelKey('c1');
  late FakeChatServer server;

  setUp(() => server = FakeChatServer()..addChannel('c1', name: '一般'));

  Future<ChatApp> pump(WidgetTester tester, {ConversationKey? conversation}) =>
      pumpChat(tester, server, Align(
        alignment: Alignment.bottomCenter,
        child: MessageComposer(conversation: conversation ?? key, autofocus: true),
      ));

  ComposerController composer(WidgetTester tester) => containerOf(tester).read(composerProvider(key).notifier);
  TextEditingValue value(WidgetTester tester) => composer(tester).text.value;

  /// 送到後端的訊息內容。
  List<String> sent() => [
        for (final c in server.calls)
          if (c.startsWith('createMessage ')) c.substring('createMessage '.length),
      ];

  IconButton button(WidgetTester tester, String name) => tester.widget<IconButton>(
        find.ancestor(of: find.byTooltip(name), matching: find.byType(IconButton)).first,
      );

  /// 模擬輸入法：[composing] 是還在選字的那一段。
  Future<void> compose(WidgetTester tester, String text, {required TextRange composing}) async {
    tester.testTextInput.updateEditingValue(TextEditingValue(
      text: text,
      selection: TextSelection.collapsed(offset: text.length),
      composing: composing,
    ));
    await tester.pump();
  }

  group('Enter', () {
    testWidgets('送出並清空，游標留在輸入框', (tester) async {
      await pump(tester);
      await tester.enterText(find.byType(TextField), '大家早');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settleChat(tester);
      expect(sent(), ['大家早']);
      expect(value(tester).text, isEmpty);
      expect(tester.testTextInput.hasAnyClients, isTrue);
    }, variant: desktop);

    testWidgets('輸入法選字中按 Enter 是選字，不送出', (tester) async {
      await pump(tester);
      await compose(tester, '你好ㄇㄚ', composing: const TextRange(start: 2, end: 4));
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settleChat(tester);
      expect(sent(), isEmpty);
      expect(value(tester).text, '你好ㄇㄚ');
    }, variant: desktop);

    testWidgets('選字剛結束就到的 Enter（Safari）也不送出，下一次按才送', (tester) async {
      await pump(tester);
      await compose(tester, '你好ㄇㄚ', composing: const TextRange(start: 2, end: 4));
      await compose(tester, '你好嗎', composing: TextRange.empty);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      expect(sent(), isEmpty);

      await tester.pump(const Duration(milliseconds: 120));
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settleChat(tester);
      expect(sent(), ['你好嗎']);
    }, variant: desktop);

    testWidgets('Shift+Enter 換行', (tester) async {
      await pump(tester);
      await tester.enterText(find.byType(TextField), '第一行');
      await tester.sendKeyDownEvent(LogicalKeyboardKey.shift);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.shift);
      await tester.pump();
      expect(sent(), isEmpty);
      expect(value(tester).text, '第一行\n');
      expect(value(tester).selection.baseOffset, 4);
    }, variant: desktop);

    testWidgets('只有空白不能送出', (tester) async {
      await pump(tester);
      expect(button(tester, '送出').onPressed, isNull);
      await tester.enterText(find.byType(TextField), '  \n  ');
      await tester.pump();
      expect(button(tester, '送出').onPressed, isNull);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settleChat(tester);
      expect(sent(), isEmpty);
    }, variant: desktop);

    testWidgets('手機的 Enter 是換行，用按鈕送出', (tester) async {
      await pump(tester);
      await tester.enterText(find.byType(TextField), '手機打的');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settleChat(tester);
      expect(sent(), isEmpty);
      await tester.tap(find.byTooltip('送出'));
      await settleChat(tester);
      expect(sent(), ['手機打的']);
    });
  });

  group('提及', () {
    testWidgets('打 @ 跳出名單，用方向鍵與 Enter 挑人，送出時帶著對方的 id', (tester) async {
      await pump(tester);
      await tester.enterText(find.byType(TextField), '請 @');
      await tester.pump();
      expect(find.text('李小華'), findsOneWidget);
      expect(find.text('所有人'), findsOneWidget);
      expect(find.text('陳我'), findsNothing, reason: '不用提及自己');

      await tester.enterText(find.byType(TextField), '請 @小');
      await tester.pump();
      expect(find.text('所有人'), findsNothing);
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      expect(sent(), isEmpty, reason: '這一下是挑人，不是送出');
      final picked = value(tester).text;
      expect(picked, anyOf('請 @王小明 ', '請 @李小華 '));

      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settleChat(tester);
      expect(sent().single, anyOf('請 @[王小明]($mingId)', '請 @[李小華]($huaId)'));
    }, variant: desktop);

    testWidgets('Esc 關掉名單，字留著', (tester) async {
      await pump(tester);
      await tester.enterText(find.byType(TextField), '@王');
      await tester.pump();
      expect(find.text('王小明'), findsOneWidget);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.pump();
      expect(find.text('王小明'), findsNothing);
      expect(value(tester).text, '@王');
    }, variant: desktop);

    testWidgets('兩個人的私訊不給「所有人」', (tester) async {
      server.addChannel('d1', type: 'dm', members: {meId, mingId});
      await pump(tester, conversation: channelKey('d1'));
      await tester.enterText(find.byType(TextField), '@');
      await tester.pump();
      expect(find.text('王小明'), findsOneWidget);
      expect(find.text('李小華'), findsNothing, reason: '不在這個私訊裡');
      expect(find.text('所有人'), findsNothing);
    }, variant: desktop);
  });

  group('附件', () {
    PickedFile file(String name) => PickedFile(name: name, bytes: Uint8List(100));

    testWidgets('一個失敗時其他的還在，重試成功後才送得出去', (tester) async {
      await pump(tester);
      final release = server.hold('uploadFile b.pdf');
      server.failNext('uploadFile a.pdf', httpError(413, {'code': 'file_too_large'}));
      composer(tester).addFiles([file('a.pdf'), file('b.pdf')]);
      await settleChat(tester);
      expect(find.text('檔案太大，沒辦法上傳'), findsOneWidget);
      expect(find.text('上傳中 50%'), findsOneWidget);

      await tester.enterText(find.byType(TextField), '附上檔案');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settleChat(tester);
      expect(sent(), isEmpty);
      expect(find.text('附件還在上傳，傳完才能送出'), findsOneWidget);

      release();
      await settleChat(tester);
      await tester.tap(find.byTooltip('送出'));
      await settleChat(tester);
      expect(sent(), isEmpty);
      expect(find.text('有附件沒有上傳成功，請重試或移除'), findsOneWidget);

      await tester.tap(find.byTooltip('重試上傳 a.pdf'));
      await settleChat(tester);
      await tester.tap(find.byTooltip('送出'));
      await settleChat(tester);
      expect(sent(), ['附上檔案']);
      expect(server.messages.last['files'], hasLength(2));
      expect(find.text('a.pdf'), findsNothing);
    }, variant: desktop);

    testWidgets('可以單獨移除', (tester) async {
      await pump(tester);
      composer(tester).addFiles([file('a.pdf'), file('b.pdf')]);
      await settleChat(tester);
      await tester.tap(find.byTooltip('移除 a.pdf'));
      await settleChat(tester);
      expect(find.text('a.pdf'), findsNothing);
      expect(find.text('b.pdf'), findsOneWidget);
    });

    testWidgets('從「＋」選檔案', (tester) async {
      useWindow(tester, const Size(700, 600));
      final app = await pumpChat(
        tester,
        server,
        Align(alignment: Alignment.bottomCenter, child: MessageComposer(conversation: key)),
        extra: [
          pickFilesProvider.overrideWithValue(() async => [file('報價單.pdf')]),
        ],
      );
      expect(app.opened, isEmpty);
      await tester.tap(find.byTooltip('加入檔案或白板'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('上傳檔案'));
      await settleChat(tester);
      await settleChat(tester);
      expect(find.text('報價單.pdf'), findsOneWidget);
      expect(button(tester, '送出').onPressed, isNotNull, reason: '只有附件也能送');
    });
  });

  testWidgets('從「＋」新增白板並貼到對話', (tester) async {
    await pump(tester);
    await tester.tap(find.byTooltip('加入檔案或白板'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('新增白板'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, '白板名稱'), '官網草圖');
    await tester.tap(find.text('新增並貼上'));
    await settleChat(tester);
    await settleChat(tester);
    expect(server.calls, contains('createWhiteboard 官網草圖'));
    final message = server.messages.single;
    expect(message['type'], 'whiteboard');
    expect(message['metadata'], {'whiteboardId': 'wb-1', 'title': '官網草圖'});
  });

  testWidgets('白板建立失敗時說明原因，可以再試', (tester) async {
    await pump(tester);
    server.failNext('createWhiteboard');
    await tester.tap(find.byTooltip('加入檔案或白板'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('新增白板'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('新增並貼上'));
    await settleChat(tester);
    expect(find.text('連不上伺服器，請檢查網路'), findsOneWidget);
    expect(server.messages, isEmpty);
    await tester.tap(find.text('新增並貼上'));
    await settleChat(tester);
    await settleChat(tester);
    expect(server.messages, hasLength(1));
  });

  testWidgets('插入表情時放在游標的位置', (tester) async {
    await pump(tester);
    await tester.enterText(find.byType(TextField), '恭喜！');
    composer(tester).text.selection = const TextSelection.collapsed(offset: 2);
    await tester.tap(find.byTooltip('插入表情'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('🎉'));
    await tester.pumpAndSettle();
    expect(value(tester).text, '恭喜🎉！');
  });

  testWidgets('打到一半離開畫面不會出錯，也告訴別人停止輸入了', (tester) async {
    await pump(tester);
    await tester.enterText(find.byType(TextField), '打到一半');
    await tester.pumpWidget(const SizedBox());
    expect(tester.takeException(), isNull);
    expect(server.socket.sent.last, 'stopTyping c1');
  });

  testWidgets('打第一個字就送出「輸入中」，清空就停', (tester) async {
    await pump(tester);
    await tester.enterText(find.byType(TextField), '嗨');
    await tester.enterText(find.byType(TextField), '嗨嗨');
    expect(server.socket.sent, ['typing c1']);
    await tester.enterText(find.byType(TextField), '');
    expect(server.socket.sent, ['typing c1', 'stopTyping c1']);
  });

  testWidgets('看得到別人正在輸入，對方送出後就消失', (tester) async {
    await pump(tester);
    server.push('userTyping', {'userId': mingId, 'displayName': '王小明', 'channelId': 'c1'});
    await tester.pump();
    expect(find.text('王小明 正在輸入…'), findsOneWidget);
    server.post('c1', '來了');
    await tester.pump();
    expect(find.text('王小明 正在輸入…'), findsNothing);
  });
}
