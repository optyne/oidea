import 'dart:async';

import 'package:flutter/widgets.dart';

import 'ime_guard.dart';

/// 邊打邊找的文字框：停手一下才找，注音選字中的字不拿去找。
///
/// 不用文字框的 `onChanged`：選好的字跟選字中的字一樣時，它不會再通知一次，就永遠不會去找。
class SearchTextController extends TextEditingController {
  SearchTextController(this._onSearch) {
    ime = ImeGuard(this);
    addListener(_changed);
  }

  final void Function(String query) _onSearch;
  late final ImeGuard ime;
  Timer? _wait;
  String _last = '';

  String get query => text.trim();

  void _changed() {
    if (ime.isComposing || query == _last) return;
    _last = query;
    _wait?.cancel();
    _wait = Timer(const Duration(milliseconds: 300), () => _onSearch(query));
  }

  /// 按了 Enter：不等了，馬上找。
  void searchNow() {
    if (!(_wait?.isActive ?? false)) return;
    _wait!.cancel();
    _onSearch(query);
  }

  @override
  void dispose() {
    _wait?.cancel();
    ime.dispose();
    super.dispose();
  }
}
