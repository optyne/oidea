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

  group('畫布網址', () {
    final canvas = Uri.parse('https://app.example.test/canvas/');

    test('只有畫布自己的網址才算畫布', () {
      expect(isCanvasUrl('https://app.example.test/canvas/', canvas: canvas), isTrue);
      expect(isCanvasUrl('https://app.example.test/canvas/index.html?v=1#x', canvas: canvas), isTrue);
      for (final other in [
        null,
        '',
        'about:blank',
        'http://app.example.test/canvas/',
        'https://app.example.test/',
        'https://app.example.test:8443/canvas/',
        'https://app.example.test.evil.test/canvas/',
        'https://evil.test/canvas/',
        'https://app.example.test@evil.test/canvas/',
      ]) {
        expect(isCanvasUrl(other, canvas: canvas), isFalse, reason: '$other');
      }
    });

    test('沒有設定畫布網址時，什麼網址都不算畫布', () {
      for (final url in [null, '', 'about:blank', 'https://oidea.oadpiz.com/canvas/', 'https://app.example.test/canvas/']) {
        expect(isCanvasUrl(url, canvas: null), isFalse, reason: '$url');
      }
    });

    test('沒有給 dart-define 的建置沒有預設主機', () {
      // 測試本身就是沒有 CANVAS_URL／WEB_BASE_URL 的建置
      expect(kCanvasUrlDefine, isEmpty);
      expect(resolveCanvasUrl(), isNull);
      expect(resolveWebAppUrl(), isNull);
    });

    test('畫布網址：先看 CANVAS_URL，再看 WEB_BASE_URL 底下的 /canvas/', () {
      Uri? resolve(String canvasUrl, String web) => resolveCanvasUrl(canvasUrl: canvasUrl, webBaseUrl: web);

      expect(resolve('', ''), isNull);
      expect(resolve('https://c.example.test/canvas/', 'https://app.example.test').toString(),
          'https://c.example.test/canvas/');
      expect(resolve('https://c.example.test/canvas', '').toString(), 'https://c.example.test/canvas/');
      expect(resolve('', 'https://app.example.test').toString(), 'https://app.example.test/canvas/');
      expect(resolve('', 'https://app.example.test/oidea/').toString(), 'https://app.example.test/oidea/canvas/');
      expect(resolve('', 'http://localhost:8080').toString(), 'http://localhost:8080/canvas/');
      // 不是完整的 http(s) 網址就當作沒設定
      for (final bad in ['app.example.test/canvas/', 'javascript:alert(1)', 'file:///canvas/', 'https://', 'https://u:p@evil.test/canvas/']) {
        expect(resolve(bad, ''), isNull, reason: bad);
        expect(resolve('', bad), isNull, reason: bad);
      }
      // 設錯的 CANVAS_URL 不會擋住 WEB_BASE_URL
      expect(resolve('nonsense', 'https://app.example.test').toString(), 'https://app.example.test/canvas/');
    });

    test('網頁版網址：先看 WEB_BASE_URL，再從 CANVAS_URL 往上一層', () {
      Uri? resolve(String canvasUrl, String web) => resolveWebAppUrl(canvasUrl: canvasUrl, webBaseUrl: web);

      expect(resolve('', ''), isNull);
      expect(resolve('https://c.example.test/canvas/', 'https://app.example.test').toString(),
          'https://app.example.test/');
      expect(resolve('https://app.example.test/canvas/', '').toString(), 'https://app.example.test/');
      expect(resolve('https://app.example.test/oidea/canvas', '').toString(), 'https://app.example.test/oidea/');
      // 畫布放在別的地方時推不出網頁版在哪裡
      expect(resolve('https://canvas.example.test/', ''), isNull);
    });

    test('網頁版裡某一頁白板的網址', () {
      expect(
        whiteboardWebUrl(Uri.parse('https://app.example.test/'), boardId: 'b-1', pageId: 'p-1').toString(),
        'https://app.example.test/#/whiteboard/excalidraw/b-1/p-1',
      );
      expect(
        whiteboardWebUrl(Uri.parse('https://app.example.test/oidea/'), boardId: 'b/1', pageId: 'p?1').toString(),
        'https://app.example.test/oidea/#/whiteboard/excalidraw/b%2F1/p%3F1',
      );
    });

    test('內嵌瀏覽器：畫布照常載入，連結開在外面，其他擋掉', () {
      CanvasNavigation go(String url, {bool main = true, Uri? to}) =>
          canvasNavigation(url: url, isMainFrame: main, canvas: to ?? canvas);

      expect(go('https://app.example.test/canvas/'), CanvasNavigation.allow);
      expect(go('https://app.example.test/canvas/index.html#x'), CanvasNavigation.allow);
      expect(go('https://evil.test/canvas/'), CanvasNavigation.external);
      expect(go('https://app.example.test/'), CanvasNavigation.external);
      expect(go('http://app.example.test/canvas/'), CanvasNavigation.external);
      expect(go('mailto:someone@example.test'), CanvasNavigation.external);
      expect(go('javascript:alert(1)'), CanvasNavigation.block);
      expect(go('file:///etc/passwd'), CanvasNavigation.block);
      expect(go('intent://scan/#Intent;end'), CanvasNavigation.block);
      // 子框架（例如白板裡嵌的影片）不會把畫布換掉
      expect(go('https://video.example.test/embed/1', main: false), CanvasNavigation.allow);
    });

    test('網頁版：只收自己網域、而且是畫布 iframe 送來的訊息', () {
      const host = 'https://app.example.test';
      bool accepts(String origin, {bool fromFrame = true, String hostOrigin = host}) =>
          acceptsCanvasMessage(origin: origin, hostOrigin: hostOrigin, fromCanvasFrame: fromFrame);

      expect(accepts(host), isTrue);
      expect(accepts(host, fromFrame: false), isFalse, reason: '同網域的其他視窗');
      expect(accepts('https://evil.test'), isFalse, reason: 'iframe 被導到別的網域');
      expect(accepts('https://evil.test', fromFrame: false), isFalse);
      expect(accepts('http://app.example.test'), isFalse);
      expect(accepts('https://app.example.test:8443'), isFalse);
      expect(accepts('null'), isFalse);
      expect(accepts('', hostOrigin: ''), isFalse);
    });
  });
}
