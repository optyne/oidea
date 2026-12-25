import 'package:flutter/widgets.dart';

import 'page_host.dart';

PageHost createPageHost() => AppPageHost();

/// 手機與桌面版：前景看 App 的生命週期，瀏覽器才有的功能都沒有。
class AppPageHost implements PageHost {
  final Set<AppLifecycleListener> _listeners = {};

  @override
  bool get isForeground => switch (WidgetsBinding.instance.lifecycleState) {
        null || AppLifecycleState.resumed => true,
        _ => false,
      };

  @override
  Unsubscribe onForegroundChange(VoidCallback callback) {
    final listener = AppLifecycleListener(onStateChange: (_) => callback());
    _listeners.add(listener);
    return () {
      if (_listeners.remove(listener)) listener.dispose();
    };
  }

  @override
  DesktopNotice get desktopNotice => DesktopNotice.unsupported;

  @override
  Future<DesktopNotice> askForDesktopNotice() async => DesktopNotice.unsupported;

  @override
  void showDesktopNotice({
    required String title,
    required String body,
    required String tag,
    required VoidCallback onTap,
  }) {}

  @override
  Unsubscribe onPasteFiles(ValueChanged<List<PickedFile>> callback) => () {};

  @override
  Unsubscribe onFileDrag(ValueChanged<FileDrag> callback) => () {};

  @override
  void dispose() {
    for (final listener in _listeners) {
      listener.dispose();
    }
    _listeners.clear();
  }
}
