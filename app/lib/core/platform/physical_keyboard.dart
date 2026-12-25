import 'package:flutter/foundation.dart';

/// 用實體鍵盤的裝置：電腦，包含電腦上的瀏覽器。
///
/// 手機點進輸入框會跳出螢幕鍵盤，也沒有 Shift+Enter，所以有幾個行為要分開。
bool get hasPhysicalKeyboard => switch (defaultTargetPlatform) {
      TargetPlatform.android || TargetPlatform.iOS || TargetPlatform.fuchsia => false,
      _ => true,
    };
