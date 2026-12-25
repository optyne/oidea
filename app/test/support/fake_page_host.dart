import 'package:flutter/foundation.dart';
import 'package:oidea/features/chat/platform/page_host.dart';

/// 假的瀏覽器分頁：前景、通知授權、貼上與拖曳都由測試控制。
class FakePageHost implements PageHost {
  FakePageHost({this.desktopNotice = DesktopNotice.notAsked});

  bool _foreground = true;
  final Set<VoidCallback> _foregroundCallbacks = {};
  final Set<ValueChanged<List<PickedFile>>> _pasteCallbacks = {};
  final Set<ValueChanged<FileDrag>> _dragCallbacks = {};

  @override
  DesktopNotice desktopNotice;

  /// 使用者被問到時會怎麼回答。
  DesktopNotice answer = DesktopNotice.allowed;
  int asked = 0;

  /// 跳出過的通知。
  final List<({String title, String body, String tag, VoidCallback onTap})> notices = [];

  void setForeground(bool value) {
    _foreground = value;
    for (final callback in _foregroundCallbacks.toList()) {
      callback();
    }
  }

  void paste(List<PickedFile> files) {
    for (final callback in _pasteCallbacks.toList()) {
      callback(files);
    }
  }

  void drag(FileDrag event) {
    for (final callback in _dragCallbacks.toList()) {
      callback(event);
    }
  }

  @override
  bool get isForeground => _foreground;

  @override
  Unsubscribe onForegroundChange(VoidCallback callback) {
    _foregroundCallbacks.add(callback);
    return () => _foregroundCallbacks.remove(callback);
  }

  @override
  Future<DesktopNotice> askForDesktopNotice() async {
    asked++;
    return desktopNotice = answer;
  }

  @override
  void showDesktopNotice({
    required String title,
    required String body,
    required String tag,
    required VoidCallback onTap,
  }) =>
      notices.add((title: title, body: body, tag: tag, onTap: onTap));

  @override
  Unsubscribe onPasteFiles(ValueChanged<List<PickedFile>> callback) {
    _pasteCallbacks.add(callback);
    return () => _pasteCallbacks.remove(callback);
  }

  @override
  Unsubscribe onFileDrag(ValueChanged<FileDrag> callback) {
    _dragCallbacks.add(callback);
    return () => _dragCallbacks.remove(callback);
  }

  @override
  void dispose() {}
}
