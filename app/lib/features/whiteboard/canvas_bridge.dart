import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

/// 手機、平板 App 用的畫布網址（`--dart-define=CANVAS_URL=https://…/canvas/`）。
/// 網頁版不看這個，一律用同網域的 `/canvas/`。
///
/// 沒有預設值：畫布會拿到登入的 token，不可以在沒設定時連到別人的主機。
const kCanvasUrlDefine = String.fromEnvironment('CANVAS_URL');

/// 網頁版的網址（`--dart-define=WEB_BASE_URL=https://…`）。畫布就放在它底下的 `/canvas/`。
const kWebBaseUrlDefine = String.fromEnvironment('WEB_BASE_URL');

/// 沒有設定畫布網址時給使用者看的說明。
const kCanvasNotConfiguredMessage = '尚未設定白板網址，無法開啟白板。\n請管理員在建置 App 時設定 CANVAS_URL 或 WEB_BASE_URL。';

/// 設定值要是完整的 http(s) 網址；路徑一律以 `/` 結尾，query、fragment 不留。
Uri? _configuredUrl(String raw) {
  final uri = Uri.tryParse(raw.trim());
  if (uri == null || !const {'http', 'https'}.contains(uri.scheme)) return null;
  if (uri.host.isEmpty || uri.userInfo.isNotEmpty) return null;
  final path = uri.path.endsWith('/') ? uri.path : '${uri.path}/';
  return Uri(scheme: uri.scheme, host: uri.host, port: uri.hasPort ? uri.port : null, path: path);
}

/// 畫布的網址：有 `CANVAS_URL` 就用它，否則用 `WEB_BASE_URL` 底下的 `/canvas/`。
/// 兩個都沒設定（或不是 http(s) 網址）是 null，這時不可以載入任何東西。
Uri? resolveCanvasUrl({String canvasUrl = kCanvasUrlDefine, String webBaseUrl = kWebBaseUrlDefine}) {
  final canvas = _configuredUrl(canvasUrl);
  if (canvas != null) return canvas;
  final web = _configuredUrl(webBaseUrl);
  return web?.replace(path: '${web.path}canvas/');
}

/// 網頁版的網址（桌面版開瀏覽器用）：有 `WEB_BASE_URL` 就用它，否則從 `…/canvas/` 往上一層。
/// 推不出來是 null。
Uri? resolveWebAppUrl({String canvasUrl = kCanvasUrlDefine, String webBaseUrl = kWebBaseUrlDefine}) {
  final web = _configuredUrl(webBaseUrl);
  if (web != null) return web;
  final canvas = _configuredUrl(canvasUrl);
  if (canvas == null || !canvas.path.endsWith('/canvas/')) return null;
  return canvas.replace(path: canvas.path.substring(0, canvas.path.length - 'canvas/'.length));
}

/// 網頁版裡某一頁白板的網址（網頁版用 hash 路由）。
Uri whiteboardWebUrl(Uri webApp, {required String boardId, required String pageId}) => webApp.replace(
      fragment: '/whiteboard/excalidraw/${Uri.encodeComponent(boardId)}/${Uri.encodeComponent(pageId)}',
    );

/// [url] 是不是畫布。內嵌瀏覽器要是跑到別的網站，不可以把 token 交出去。
/// [canvas] 是 null（沒有設定）時，什麼網址都不算。
bool isCanvasUrl(String? url, {required Uri? canvas}) {
  final uri = Uri.tryParse(url ?? '');
  return uri != null &&
      canvas != null &&
      uri.scheme == canvas.scheme &&
      uri.host == canvas.host &&
      uri.port == canvas.port &&
      uri.path.startsWith(canvas.path);
}

/// 內嵌瀏覽器要換網址時怎麼辦。
enum CanvasNavigation {
  /// 照常載入（畫布自己，或畫布裡的子框架）。
  allow,

  /// 白板裡的連結：開在外面的瀏覽器，不要把畫布換掉。
  external,

  /// 擋掉。
  block,
}

CanvasNavigation canvasNavigation({required String url, required bool isMainFrame, required Uri? canvas}) {
  if (!isMainFrame || isCanvasUrl(url, canvas: canvas)) return CanvasNavigation.allow;
  final uri = Uri.tryParse(url);
  return uri != null && const {'http', 'https', 'mailto'}.contains(uri.scheme)
      ? CanvasNavigation.external
      : CanvasNavigation.block;
}

/// 網頁版：視窗收到的 message 是不是畫布的 iframe 送來的。其他分頁、外掛也能送訊息到
/// 這個視窗，所以只認這個 iframe（[fromCanvasFrame]），而且它還在我們自己的網域。
bool acceptsCanvasMessage({
  required String origin,
  required String hostOrigin,
  required bool fromCanvasFrame,
}) =>
    fromCanvasFrame && hostOrigin.isNotEmpty && origin == hostOrigin;

/// App 與畫布小前端之間的橋；另一頭是 canvas-web/src/bridge.ts，訊息都是 JSON 字串。
///
/// App → 畫布：init、token、theme、flush。
/// 畫布 → App：ready、tokenRequest、dirty／saved／error、flushed、pageChanged。
///
/// 這裡只管協定。怎麼送、怎麼確認訊息真的是畫布送來的，由放畫布的元件（iframe、內嵌瀏覽器）負責。
class CanvasBridge {
  CanvasBridge({required this.init, required this.token, this.onPageChanged});

  /// init 的內容（token 以外）。畫布重新載入時會再問一次。
  final Map<String, Object?> Function() init;

  /// 現在有效的 access token；沒有登入是 null。
  final Future<String?> Function() token;

  /// 使用者在畫布裡換了頁。
  final void Function(String pageId, String format)? onPageChanged;

  /// 把一則訊息送進畫布。
  void Function(String message)? send;

  /// 畫布載入好了。
  final ready = ValueNotifier(false);

  /// 畫布載入失敗（例如沒有網路）。由放畫布的元件設定，說明與「重試」也由它顯示。
  final failed = ValueNotifier(false);

  bool _saved = true;
  Completer<bool>? _flushing;
  bool _disposed = false;

  /// 收到畫布的一則訊息。
  Future<void> receive(String raw) async {
    final Object? message;
    try {
      message = jsonDecode(raw);
    } on FormatException {
      return;
    }
    if (message is! Map) return;
    switch (message['type']) {
      case 'ready':
        final token = await _currentToken();
        if (_disposed) return;
        _post({'type': 'init', 'token': token, ...init()});
        ready.value = true;
      case 'tokenRequest':
        final token = await _currentToken();
        _post({'type': 'token', 'requestId': message['requestId'], 'token': token});
      case 'saved':
        _saved = true;
      case 'dirty' || 'error':
        _saved = false;
      case 'flushed':
        _flushing?.complete(message['saved'] == true);
        _flushing = null;
      case 'pageChanged':
        final (pageId, format) = (message['pageId'], message['format']);
        if (pageId is String && format is String) onPageChanged?.call(pageId, format);
    }
  }

  /// App 換了深淺色（'light' 或 'dark'）。
  void setTheme(String theme) {
    if (ready.value) _post({'type': 'theme', 'theme': theme});
  }

  /// 要離開畫布了：請它把還沒送的送完。回傳是不是全部存到伺服器了。
  Future<bool> flush({Duration timeout = const Duration(seconds: 4)}) {
    if (!ready.value) return Future.value(true);
    final flushing = _flushing;
    if (flushing != null) return flushing.future;
    final done = _flushing = Completer<bool>();
    // 畫布沒有回答（例如正在重新載入）就照最後一次的狀態
    final timer = Timer(timeout, () {
      _flushing = null;
      done.complete(_saved);
    });
    _post({'type': 'flush'});
    return done.future.whenComplete(timer.cancel);
  }

  void dispose() {
    _disposed = true;
    send = null;
    ready.dispose();
    failed.dispose();
  }

  Future<String?> _currentToken() async {
    try {
      return await token();
    } catch (_) {
      // 畫布收到空的會自己再要一次
      return null;
    }
  }

  void _post(Map<String, Object?> message) => send?.call(jsonEncode(message));
}
