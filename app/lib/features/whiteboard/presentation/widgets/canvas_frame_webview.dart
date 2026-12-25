import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../../../shared/widgets/common_widgets.dart';
import '../../canvas_bridge.dart';

/// 手機與平板：畫布放在 App 內嵌的瀏覽器裡。
class CanvasFrame extends StatefulWidget {
  const CanvasFrame({super.key, required this.bridge});

  final CanvasBridge bridge;

  @override
  State<CanvasFrame> createState() => _CanvasFrameState();
}

class _CanvasFrameState extends State<CanvasFrame> {
  late final WebViewController _controller;

  @override
  void initState() {
    super.initState();
    widget.bridge.send = _send;
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..addJavaScriptChannel(
        'OideaBridge',
        onMessageReceived: (message) => widget.bridge.receive(message.message),
      )
      ..setNavigationDelegate(NavigationDelegate(
        onNavigationRequest: _navigate,
        onWebResourceError: (error) {
          if (mounted && (error.isForMainFrame ?? true)) widget.bridge.failed.value = true;
        },
      ))
      ..loadRequest(Uri.parse(kCanvasUrl));
  }

  Future<void> _send(String message) async {
    if (!isCanvasUrl(await _controller.currentUrl())) return;
    try {
      // 畫布收的是 window 的 message 事件，跟網頁版同一個協定
      await _controller.runJavaScript(
        "window.dispatchEvent(new MessageEvent('message', {data: ${jsonEncode(message)}}));",
      );
    } catch (_) {
      // 正在重新載入時會失敗；載好之後畫布會再送一次 ready
    }
  }

  NavigationDecision _navigate(NavigationRequest request) {
    if (!request.isMainFrame || isCanvasUrl(request.url)) return NavigationDecision.navigate;
    // 白板裡的連結開在外面的瀏覽器，不要把畫布換掉
    final uri = Uri.tryParse(request.url);
    if (uri != null && const {'http', 'https', 'mailto'}.contains(uri.scheme)) {
      launchUrl(uri, mode: LaunchMode.externalApplication);
    }
    return NavigationDecision.prevent;
  }

  void _retry() {
    widget.bridge.failed.value = false;
    _controller.loadRequest(Uri.parse(kCanvasUrl));
  }

  @override
  Widget build(BuildContext context) => ValueListenableBuilder(
        valueListenable: widget.bridge.failed,
        builder: (_, failed, __) => failed
            ? AppErrorWidget(message: '白板載入失敗，請確認網路後再試一次。', onRetry: _retry)
            : WebViewWidget(controller: _controller),
      );
}
