import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:oidea/features/whiteboard/canvas_bridge.dart';

void main() {
  late List<Map<String, dynamic>> sent;
  late List<(String, String)> pages;
  late String? token;
  late CanvasBridge bridge;

  Future<void> say(Map<String, Object?> message) => bridge.receive(jsonEncode(message));

  setUp(() {
    sent = [];
    pages = [];
    token = 'token-1';
    bridge = CanvasBridge(
      init: () => {'boardId': 'b-1', 'pageId': 'p-1'},
      token: () async => token,
      onPageChanged: (pageId, format) => pages.add((pageId, format)),
    )..send = (raw) => sent.add(jsonDecode(raw) as Map<String, dynamic>);
  });

  test('畫布準備好 → 給 init；重新載入再準備好一次 → 再給一次，token 用當時的', () async {
    expect(bridge.ready.value, isFalse);
    await say({'type': 'ready'});
    expect(bridge.ready.value, isTrue);
    token = 'token-2';
    await say({'type': 'ready'});
    expect(sent, [
      {'type': 'init', 'token': 'token-1', 'boardId': 'b-1', 'pageId': 'p-1'},
      {'type': 'init', 'token': 'token-2', 'boardId': 'b-1', 'pageId': 'p-1'},
    ]);
  });

  test('畫布要新 token → 回同一個 requestId 與當時有效的 token；拿不到就回空的', () async {
    token = 'token-2';
    await say({'type': 'tokenRequest', 'requestId': 'r-1'});
    token = null;
    await say({'type': 'tokenRequest', 'requestId': 'r-2'});
    expect(sent, [
      {'type': 'token', 'requestId': 'r-1', 'token': 'token-2'},
      {'type': 'token', 'requestId': 'r-2', 'token': null},
    ]);
  });

  test('看不懂的訊息不理，不會壞掉', () async {
    for (final raw in ['', 'not json', '1', '[]', '{"type":"nope"}', '{"type":"pageChanged","pageId":1}']) {
      await bridge.receive(raw);
    }
    expect(sent, isEmpty);
    expect(pages, isEmpty);
  });

  test('在畫布裡換頁 → 通知 App', () async {
    await say({'type': 'pageChanged', 'pageId': 'p-2', 'format': 'pencilkit'});
    expect(pages, [('p-2', 'pencilkit')]);
  });

  group('離開前先存好', () {
    test('還沒載入完就離開：沒有東西要存', () async {
      expect(await bridge.flush(), isTrue);
      expect(sent, isEmpty);
    });

    test('等畫布回答；同時問兩次只送一次', () async {
      await say({'type': 'ready'});
      final answers = Future.wait([bridge.flush(), bridge.flush()]);
      await say({'type': 'flushed', 'saved': false});
      expect(await answers, [false, false]);
      expect(sent.where((message) => message['type'] == 'flush'), hasLength(1));

      final again = bridge.flush();
      await say({'type': 'flushed', 'saved': true});
      expect(await again, isTrue);
    });

    test('畫布沒有回答 → 時間到就照最後一次的狀態', () async {
      const soon = Duration(milliseconds: 5);
      await say({'type': 'ready'});
      expect(await bridge.flush(timeout: soon), isTrue);
      await say({'type': 'dirty'});
      expect(await bridge.flush(timeout: soon), isFalse);
      await say({'type': 'error', 'message': 'x'});
      expect(await bridge.flush(timeout: soon), isFalse);
      await say({'type': 'saved'});
      expect(await bridge.flush(timeout: soon), isTrue);
    });
  });

  test('關掉之後不再送任何東西（token 是關掉之後才拿到的也一樣）', () async {
    final late = say({'type': 'ready'});
    final lateToken = say({'type': 'tokenRequest', 'requestId': 'r-1'});
    bridge.dispose();
    await Future.wait([late, lateToken]);
    expect(sent, isEmpty);
  });

  test('只有畫布自己的網址才算畫布', () {
    expect(isCanvasUrl('https://oidea.oadpiz.com/canvas/'), isTrue);
    expect(isCanvasUrl('https://oidea.oadpiz.com/canvas/index.html?v=1#x'), isTrue);
    for (final other in [
      null,
      '',
      'about:blank',
      'http://oidea.oadpiz.com/canvas/',
      'https://oidea.oadpiz.com/',
      'https://oidea.oadpiz.com:8443/canvas/',
      'https://oidea.oadpiz.com.evil.test/canvas/',
      'https://evil.test/canvas/',
      'https://oidea.oadpiz.com@evil.test/canvas/',
    ]) {
      expect(isCanvasUrl(other), isFalse, reason: '$other');
    }
  });
}
