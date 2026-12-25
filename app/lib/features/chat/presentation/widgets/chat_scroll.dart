import 'dart:math' as math;

import 'package:flutter/widgets.dart';

/// 訊息列表的捲動。
///
/// 列表從下往上排（`reverse: true`），以某一則訊息為中心：位置 0 是那一則貼在畫面底部，
/// 負的往下看較新的，正的往上看較舊的。中心兩邊各自長高，都不會動到正在看的地方。
///
/// 一般的捲動位置少了三件聊天需要的事。這裡都在排版當下做完，所以畫面不會閃：
/// 1. 停在最底下時，下面多了東西就跟著往下。
/// 2. 跳到某一則時，把它放在看得到的地方。
/// 3. 中心以上的內容不到一個畫面高時，不會往上捲出一片空白。
class ChatScrollController extends ScrollController {
  ChatScrollController({this.alignTop = false}) : super(keepScrollOffset: false);

  /// 內容不到一個畫面高時要靠上（討論串）還是靠下（頻道）。
  final bool alignTop;

  /// 最底下是不是真的最新。後面還有沒載入的訊息時，接上去的內容不可以把畫面帶著走。
  bool followsBottom = true;

  /// 中心以上全部內容的高度，由 [probe] 在排版時量。
  double _olderExtent = 0;

  /// 下一次排版時要停在哪裡。
  _Aim? _aim;

  void toBottom() => _aimAt((min, max, _) => min);

  void toTop() => _aimAt((min, max, _) => max);

  /// 停在中心那一則，放在畫面中間偏下；太高的話讓它的開頭看得到。
  void toCenter(double Function() centerHeight) => _aimAt((min, max, viewport) {
        final raise = math.min(viewport * 0.4, viewport - centerHeight() - 16);
        return (-raise).clamp(min, max);
      });

  void _aimAt(_Aim aim) {
    _aim = aim;
    if (hasClients) (position as _ChatScrollPosition).layoutAgain();
  }

  /// 放在 slivers 的最後一個，用來量中心以上的總高度。
  Widget probe() => SliverLayoutBuilder(builder: (_, constraints) {
        _olderExtent = constraints.precedingScrollExtent;
        return const SliverToBoxAdapter();
      });

  @override
  ScrollPosition createScrollPosition(ScrollPhysics physics, ScrollContext context, ScrollPosition? oldPosition) =>
      _ChatScrollPosition(this, physics: physics, context: context, oldPosition: oldPosition);
}

typedef _Aim = double Function(double min, double max, double viewport);

class _ChatScrollPosition extends ScrollPositionWithSingleContext {
  _ChatScrollPosition(this._controller, {required super.physics, required super.context, super.oldPosition})
      : super(keepScrollOffset: false);

  final ChatScrollController _controller;

  /// 列表沒排到的部分高度是估的，換了位置之後會再變一點。試幾次就好，不能沒完沒了。
  static const _maxCorrections = 10;
  int _corrections = 0;
  bool _following = false;

  void layoutAgain() {
    goIdle();
    notifyListeners();
  }

  @override
  bool applyContentDimensions(double minScrollExtent, double maxScrollExtent) {
    // 最舊的內容剛好貼齊畫面頂端的位置。
    final topAligned = _controller._olderExtent - viewportDimension;
    final min = _controller.alignTop ? math.min(minScrollExtent, topAligned) : minScrollExtent;
    final max = math.max(min, topAligned);

    _following = _following || _shouldFollow(min);
    final aim = _controller._aim ?? (_following ? (min, max, _) => min : null);
    if (aim != null && _corrections < _maxCorrections) {
      final goal = aim(min, max, viewportDimension);
      if ((goal - pixels).abs() > 0.01) {
        _corrections++;
        correctPixels(goal);
        return false; // 用新的位置重新排一次
      }
    }
    if (!super.applyContentDimensions(min, max)) return false;
    _controller._aim = null;
    _following = false;
    _corrections = 0;
    return true;
  }

  /// 第一次排版從最底下開始；之後原本就停在最底下的話，下面長高了要跟著走。
  bool _shouldFollow(double min) {
    if (!hasContentDimensions) return true;
    final bottom = minScrollExtent;
    return _controller.followsBottom && (pixels - bottom).abs() < 1 && (min - bottom).abs() > 0.01;
  }
}
