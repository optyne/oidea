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
  /// 沒有設定是 null：這時不開內嵌瀏覽器，什麼都不載入。
  final Uri? _canvas = resolveCanvasUrl();
  WebViewController? _controller;

  @override
  void initState() {
    super.initState();
    final canvas = _canvas;
    if (canvas == null) {
      // 外面那層「正在開啟白板…」要收掉，說明才看得到
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) widget.bridge.failed.value = true;
      });
      return;
    }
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
      ..loadRequest(canvas);
  }

  Future<void> _send(String message) async {
    final controller = _controller;
    if (controller == null || !isCanvasUrl(await controller.currentUrl(), canvas: _canvas)) return;
    try {
      // 畫布收的是 window 的 message 事件，跟網頁版同一個協定
      await controller.runJavaScript(
        "window.dispatchEvent(new MessageEvent('message', {data: ${jsonEncode(message)}}));",
      );
    } catch (_) {
      // 正在重新載入時會失敗；載好之後畫布會再送一次 ready
    }
  }

  NavigationDecision _navigate(NavigationRequest request) {
    switch (canvasNavigation(url: request.url, isMainFrame: request.isMainFrame, canvas: _canvas)) {
      case CanvasNavigation.allow:
        return NavigationDecision.navigate;
      case CanvasNavigation.external:
        launchUrl(Uri.parse(request.url), mode: LaunchMode.externalApplication);
        return NavigationDecision.prevent;
      case CanvasNavigation.block:
        return NavigationDecision.prevent;
    }
  }

  void _retry() {
    final canvas = _canvas;
    if (canvas == null) return;
    widget.bridge.failed.value = false;
    _controller?.loadRequest(canvas);
  }

  @override
  Widget build(BuildContext context) {
    final controller = _controller;
    if (controller == null) return const AppErrorWidget(message: kCanvasNotConfiguredMessage);
    return ValueListenableBuilder(
      valueListenable: widget.bridge.failed,
      builder: (_, failed, __) => failed
          ? AppErrorWidget(message: '白板載入失敗，請確認網路後再試一次。', onRetry: _retry)
          : WebViewWidget(controller: controller),
    );
  }
}
