import 'dart:js_interop';
import 'dart:ui_web' as ui_web;

import 'package:flutter/material.dart';
import 'package:web/web.dart' as web;

import '../../canvas_bridge.dart';

/// 網頁版：畫布放在同網域 `/canvas/` 的 iframe 裡。
class CanvasFrame extends StatefulWidget {
  const CanvasFrame({super.key, required this.bridge});

  final CanvasBridge bridge;

  @override
  State<CanvasFrame> createState() => _CanvasFrameState();
}

class _CanvasFrameState extends State<CanvasFrame> {
  static int _count = 0;

  // 同一個名稱只有第一次登記有效，所以每次打開都用新的名稱，才會拿到自己的 iframe
  final _viewType = 'oidea-canvas-${_count++}';

  final _iframe = web.HTMLIFrameElement()
    ..src = '/canvas/'
    ..style.border = 'none'
    ..style.width = '100%'
    ..style.height = '100%';

  late final JSFunction _listener = _receive.toJS;

  String get _origin => web.window.location.origin;

  @override
  void initState() {
    super.initState();
    ui_web.platformViewRegistry.registerViewFactory(_viewType, (int _) => _iframe);
    web.window.addEventListener('message', _listener);
    widget.bridge.send = _send;
    WidgetsBinding.instance.addPostFrameCallback(_yieldToOverlays);
  }

  @override
  void dispose() {
    web.window.removeEventListener('message', _listener);
    super.dispose();
  }

  void _send(String message) => _iframe.contentWindow?.postMessage(message.toJS, _origin.toJS);

  void _receive(web.MessageEvent event) {
    final JSAny? source = event.source;
    final accepted = acceptsCanvasMessage(
      origin: event.origin,
      hostOrigin: _origin,
      fromCanvasFrame: source.strictEquals(_iframe.contentWindow).toDart,
    );
    if (!accepted) return;
    final JSAny? data = event.data;
    if (data.typeofEquals('string')) widget.bridge.receive((data as JSString).toDart);
  }

  /// iframe 會把疊在它上面的對話框、選單、側欄的點擊吃掉。每次畫面更新時看一下，
  /// 有東西蓋著就先讓它不收點擊。
  void _yieldToOverlays(Duration _) {
    if (!mounted) return;
    final covered =
        Navigator.of(context, rootNavigator: true).canPop() || ModalRoute.of(context)?.isCurrent == false;
    _iframe.style.pointerEvents = covered ? 'none' : 'auto';
    WidgetsBinding.instance.addPostFrameCallback(_yieldToOverlays);
  }

  @override
  Widget build(BuildContext context) => HtmlElementView(viewType: _viewType);
}
