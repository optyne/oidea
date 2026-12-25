import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

/// 手機、平板 App 用的畫布網址。網頁版不看這個，一律用同網域的 `/canvas/`。
const kCanvasUrl = String.fromEnvironment(
  'CANVAS_URL',
  defaultValue: 'https://oidea.oadpiz.com/canvas/',
);

/// [url] 是不是畫布。內嵌瀏覽器要是跑到別的網站，不可以把 token 交出去。
bool isCanvasUrl(String? url) {
  final uri = Uri.tryParse(url ?? '');
  final canvas = Uri.parse(kCanvasUrl);
  return uri != null &&
      uri.scheme == canvas.scheme &&
      uri.host == canvas.host &&
      uri.port == canvas.port &&
      uri.path.startsWith(canvas.path);
}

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
