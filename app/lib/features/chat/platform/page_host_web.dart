import 'dart:async';
import 'dart:js_interop';
import 'dart:js_interop_unsafe';

import 'package:flutter/widgets.dart';
import 'package:web/web.dart' as web;

import 'page_host.dart';

PageHost createPageHost() => WebPageHost();

class WebPageHost implements PageHost {
  final Set<Unsubscribe> _subscriptions = {};

  Unsubscribe _listen(web.EventTarget target, String type, void Function(web.Event event) handler) {
    final callback = handler.toJS;
    target.addEventListener(type, callback);
    return () => target.removeEventListener(type, callback);
  }

  /// 把幾個監聽綁成一個取消函式；離開時沒取消的由 [dispose] 收掉。
  Unsubscribe _bundle(List<Unsubscribe> parts) {
    late final Unsubscribe cancel;
    cancel = () {
      if (!_subscriptions.remove(cancel)) return;
      for (final part in parts) {
        part();
      }
    };
    _subscriptions.add(cancel);
    return cancel;
  }

  // ── 前景 ──

  @override
  bool get isForeground => web.document.visibilityState == 'visible' && web.document.hasFocus();

  @override
  Unsubscribe onForegroundChange(VoidCallback callback) => _bundle([
        _listen(web.window, 'focus', (_) => callback()),
        _listen(web.window, 'blur', (_) => callback()),
        _listen(web.document, 'visibilitychange', (_) => callback()),
      ]);

  // ── 桌面通知 ──

  static bool get _supported => globalContext.has('Notification');

  static DesktopNotice _parse(String permission) => switch (permission) {
        'granted' => DesktopNotice.allowed,
        'denied' => DesktopNotice.blocked,
        _ => DesktopNotice.notAsked,
      };

  @override
  DesktopNotice get desktopNotice =>
      _supported ? _parse(web.Notification.permission) : DesktopNotice.unsupported;

  @override
  Future<DesktopNotice> askForDesktopNotice() async {
    if (!_supported) return DesktopNotice.unsupported;
    try {
      return _parse((await web.Notification.requestPermission().toDart).toDart);
    } catch (_) {
      return desktopNotice;
    }
  }

  @override
  void showDesktopNotice({
    required String title,
    required String body,
    required String tag,
    required VoidCallback onTap,
  }) {
    if (desktopNotice != DesktopNotice.allowed) return;
    try {
      final notice = web.Notification(
        title,
        web.NotificationOptions(body: body, tag: tag, icon: 'icons/Icon-192.png'),
      );
      notice.onclick = ((web.Event _) {
        web.window.focus();
        notice.close();
        onTap();
      }).toJS;
    } catch (_) {
      // Android 的瀏覽器不能從頁面直接跳通知；鈴鐺與未讀數字照樣看得到。
    }
  }

  // ── 貼上與拖曳 ──

  static Future<List<PickedFile>> _read(web.FileList? files) => Future.wait([
        for (var i = 0; i < (files?.length ?? 0); i++)
          if (files!.item(i) case final file?) _readOne(file),
      ]);

  static Future<PickedFile> _readOne(web.File file) async {
    try {
      final buffer = await file.arrayBuffer().toDart;
      return PickedFile(name: file.name, mimeType: file.type, bytes: buffer.toDart.asUint8List());
    } catch (_) {
      return PickedFile(name: file.name, mimeType: file.type, bytes: null);
    }
  }

  static bool _has(web.DataTransfer data, String type) => data.types.toDart.any((t) => t.toDart == type);

  @override
  Unsubscribe onPasteFiles(ValueChanged<List<PickedFile>> callback) => _bundle([
        _listen(web.document, 'paste', (event) {
          final data = (event as web.ClipboardEvent).clipboardData;
          if (data == null || data.files.length == 0) return;
          // 從試算表或文件複製時，剪貼簿同時有文字和一張圖；使用者要的是文字。
          if (_has(data, 'text/html') && data.getData('text/plain').isNotEmpty) return;
          event.preventDefault();
          _read(data.files).then(callback);
        }),
      ]);

  @override
  Unsubscribe onFileDrag(ValueChanged<FileDrag> callback) {
    Timer? leaving;
    void track(web.Event event) {
      final drag = event as web.DragEvent;
      final data = drag.dataTransfer;
      if (data == null || !_has(data, 'Files')) return;
      // 不擋掉的話，放開時瀏覽器會離開這個頁面去開那個檔案。
      event.preventDefault();
      leaving?.cancel();
      callback(FileDrag(position: Offset(drag.clientX.toDouble(), drag.clientY.toDouble())));
    }

    return _bundle([
      _listen(web.window, 'dragenter', track),
      _listen(web.window, 'dragover', track),
      // 在頁面內移動也會收到 dragleave，等一下沒有再收到 dragover 才算真的拖出去。
      _listen(web.window, 'dragleave', (_) {
        leaving?.cancel();
        leaving = Timer(const Duration(milliseconds: 150), () => callback(FileDrag.ended));
      }),
      _listen(web.window, 'drop', (event) {
        final drag = event as web.DragEvent;
        final data = drag.dataTransfer;
        if (data == null || !_has(data, 'Files')) return;
        event.preventDefault();
        leaving?.cancel();
        final position = Offset(drag.clientX.toDouble(), drag.clientY.toDouble());
        _read(data.files).then((files) => callback(FileDrag(position: position, files: files)));
      }),
      () => leaving?.cancel(),
    ]);
  }

  @override
  void dispose() {
    for (final cancel in _subscriptions.toList()) {
      cancel();
    }
  }
}
