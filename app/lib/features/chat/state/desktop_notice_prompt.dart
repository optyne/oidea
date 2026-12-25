import 'dart:async';

import 'package:flutter/foundation.dart' show immutable;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../platform/page_host.dart';

@immutable
class DesktopNoticePromptState {
  const DesktopNoticePromptState(this.permission, {this.showCard = false});

  final DesktopNotice permission;

  /// 要不要在列表上方主動提一次。
  final bool showCard;

  /// 還沒打開，可以給一顆按鈕。
  bool get canTurnOn => permission == DesktopNotice.notAsked || permission == DesktopNotice.blocked;
}

/// 「開啟桌面通知」：一定要使用者自己按才問瀏覽器；按過「不用了」就不再主動提。
final desktopNoticePromptProvider =
    StateNotifierProvider<DesktopNoticePrompt, DesktopNoticePromptState>((ref) => DesktopNoticePrompt(
          ref.watch(pageHostProvider),
        ));

class DesktopNoticePrompt extends StateNotifier<DesktopNoticePromptState> {
  DesktopNoticePrompt(this._page) : super(DesktopNoticePromptState(_page.desktopNotice)) {
    unawaited(_load());
  }

  static const _dismissedKey = 'chat.desktopNotice.dismissed';

  final PageHost _page;

  Future<void> _load() async {
    final dismissed = (await SharedPreferences.getInstance()).getBool(_dismissedKey) ?? false;
    if (!mounted) return;
    final permission = _page.desktopNotice;
    state = DesktopNoticePromptState(
      permission,
      showCard: !dismissed && permission == DesktopNotice.notAsked,
    );
  }

  /// 只能在使用者按下按鈕時呼叫。
  Future<DesktopNotice> turnOn() async {
    final result = await _page.askForDesktopNotice();
    if (mounted) state = DesktopNoticePromptState(result, showCard: state.showCard && result == DesktopNotice.notAsked);
    return result;
  }

  Future<void> dismiss() async {
    state = DesktopNoticePromptState(state.permission);
    await (await SharedPreferences.getInstance()).setBool(_dismissedKey, true);
  }
}
