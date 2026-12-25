import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/core/theme/app_theme.dart';
import 'package:oidea/shared/widgets/message_body.dart';

void main() {
  final tappedUsers = <String>[];
  final tappedChannels = <String>[];

  /// 畫出來的文字片段與樣式。
  Future<List<TextSpan>> render(WidgetTester tester, String content, {String? myId}) async {
    tappedUsers.clear();
    tappedChannels.clear();
    await tester.pumpWidget(MaterialApp(
      theme: AppTheme.lightTheme,
      home: Scaffold(
        body: MessageBody(
          content: content,
          myId: myId,
          channels: const {'業務': 'c1', '業務部': 'c2'},
          onUserTap: tappedUsers.add,
          onChannelTap: tappedChannels.add,
        ),
      ),
    ));
    final spans = <TextSpan>[];
    for (final text in tester.widgetList<RichText>(find.byType(RichText))) {
      text.text.visitChildren((span) {
        if (span is TextSpan && (span.text?.isNotEmpty ?? false)) spans.add(span);
        return true;
      });
    }
    return spans;
  }

  String shown(List<TextSpan> spans) => spans.map((s) => s.text).join();
  TextSpan span(List<TextSpan> spans, String text) =>
      spans.firstWhere((s) => s.text == text, orElse: () => fail('沒有「$text」：${spans.map((s) => s.text).toList()}'));
  bool isStruck(TextSpan s) => s.style?.decoration == TextDecoration.lineThrough;

  testWidgets('單一換行就是換行；一個波浪號不是刪除線，兩個才是', (tester) async {
    var spans = await render(tester, '第一行\n第二行');
    expect(shown(spans), '第一行\n第二行');
    spans = await render(tester, '10~12 點或 3~5 點');
    expect(shown(spans), '10~12 點或 3~5 點');
    expect(spans.any(isStruck), isFalse);
    spans = await render(tester, '改成 ~~三點~~ 四點');
    expect(isStruck(span(spans, '三點')), isTrue);
  });

  testWidgets('提及顯示名稱、不露出 id，點了知道是誰；提到我的顏色不一樣', (tester) async {
    final spans = await render(tester, '請@[王小明](u-ming)跟 @[我](u-me) 看，@ming 也是', myId: 'u-me');
    expect(shown(spans), '請@王小明跟 @我 看，@ming 也是');
    (span(spans, '@王小明').recognizer! as TapGestureRecognizer).onTap!();
    (span(spans, '@ming').recognizer! as TapGestureRecognizer).onTap!();
    expect(tappedUsers, ['u-ming', '@ming']);
    expect(span(spans, '@我').style?.color, isNot(span(spans, '@王小明').style?.color));
  });

  testWidgets('網址後面直接接中文、標點、括號都不會吃進去', (tester) async {
    var spans = await render(tester, '請看https://example.com/a?b=1&c=2，謝謝');
    expect(span(spans, 'https://example.com/a?b=1&c=2').recognizer, isNotNull);
    expect(shown(spans), '請看https://example.com/a?b=1&c=2，謝謝');
    spans = await render(tester, '（www.example.com）跟 (https://a.tw/x_(1)).');
    expect(span(spans, 'www.example.com').recognizer, isNotNull);
    expect(span(spans, 'https://a.tw/x_(1)').recognizer, isNotNull);
    spans = await render(tester, '寄到 ming@example.com 就好');
    expect(span(spans, 'ming@example.com').recognizer, isNotNull);
    expect(tappedUsers, isEmpty);
  });

  testWidgets('#頻道 只認得真的有的，後面接中文也對得到', (tester) async {
    final spans = await render(tester, '到#業務部說，不是 #業務 也不是 #沒有的');
    (span(spans, '#業務部').recognizer! as TapGestureRecognizer).onTap!();
    (span(spans, '#業務').recognizer! as TapGestureRecognizer).onTap!();
    expect(tappedChannels, ['c2', 'c1']);
    expect(shown(spans), contains('#沒有的'));
  });

  testWidgets('以角括號開頭的訊息看得到；程式碼原樣顯示', (tester) async {
    var spans = await render(tester, '<div>這段</div>');
    expect(shown(spans), contains('<div>'));
    expect(shown(spans), contains('這段'));
    spans = await render(tester, '```\n<b>@ming ~~x~~</b>\n```');
    expect(shown(spans).trim(), '<b>@ming ~~x~~</b>');
  });

  testWidgets('標題不放大，外部圖片不自動載入', (tester) async {
    final spans = await render(tester, '# 公告\n\n![示意圖](https://example.com/x.png)');
    expect(span(spans, '公告').style?.fontSize, OideaFontSize.size15);
    expect(find.byType(Image), findsNothing);
    expect(find.text('示意圖'), findsOneWidget);
  });
}
