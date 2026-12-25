import 'dart:async';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// 判斷按鍵是不是輸入法選字用的。
///
/// 選字中的 Enter、上下鍵、Esc 都要留給輸入法。Safari 是先結束選字、才送來選字用的那一下 Enter，
/// 所以選字剛結束的一小段時間內，Enter 也不算數。
class ImeGuard {
  ImeGuard(this._text) {
    _text.addListener(_onChanged);
  }

  final TextEditingController _text;
  Timer? _justComposed;
  bool _wasComposing = false;

  bool get isComposing {
    final value = _text.value;
    return value.isComposingRangeValid && !value.composing.isCollapsed;
  }

  static bool isEnter(LogicalKeyboardKey key) =>
      key == LogicalKeyboardKey.enter || key == LogicalKeyboardKey.numpadEnter;

  /// 這個按鍵屬於輸入法：回 [KeyEventResult.skipRemainingHandlers]，不要自己處理。
  bool owns(KeyEvent event) => isComposing || ((_justComposed?.isActive ?? false) && isEnter(event.logicalKey));

  void _onChanged() {
    final composing = isComposing;
    if (_wasComposing && !composing) {
      _justComposed?.cancel();
      _justComposed = Timer(const Duration(milliseconds: 80), () {});
    }
    _wasComposing = composing;
  }

  void dispose() {
    _text.removeListener(_onChanged);
    _justComposed?.cancel();
  }
}
