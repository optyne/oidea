/// 聊天畫面共用的元件。時間寫法、顏色與提示是全站共用的，一併從這裡帶出去。
library;

import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../../core/theme/app_theme.dart';
import '../../../core/theme/context_colors.dart';

export '../../../core/theme/context_colors.dart';
export '../../../shared/feedback.dart';
export '../../../shared/time_format.dart';

/// 釘選的標記色。
const pinColor = Color(0xFFF59E0B);

/// 只有圖示的小按鈕；名稱給滑鼠提示與讀屏用。
class ChatIconButton extends StatelessWidget {
  const ChatIconButton({
    super.key,
    required this.icon,
    required this.label,
    required this.onPressed,
    this.size = 32,
    this.color,
  });

  final IconData icon;
  final String label;
  final VoidCallback? onPressed;
  final double size;
  final Color? color;

  @override
  Widget build(BuildContext context) => IconButton(
        icon: Icon(icon),
        iconSize: size < 32 ? 17 : OideaSize.iconMd,
        tooltip: label,
        color: color ?? context.mutedText,
        onPressed: onPressed,
        padding: EdgeInsets.zero,
        visualDensity: VisualDensity.standard,
        constraints: BoxConstraints.tightFor(width: size, height: size),
        style: IconButton.styleFrom(
          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          minimumSize: Size.square(size),
          shape: const RoundedRectangleBorder(borderRadius: OideaRadius.mdAll),
        ),
      );
}

/// 對話框的共用外框：標題列、內容、底部按鈕。
class ChatDialog extends StatelessWidget {
  const ChatDialog({super.key, required this.title, required this.child, this.actions = const [], this.height});

  final String title;
  final Widget child;
  final List<Widget> actions;

  /// 內容是清單時給固定高度，載入前後才不會忽大忽小。
  final double? height;

  @override
  Widget build(BuildContext context) => Dialog(
        clipBehavior: Clip.antiAlias,
        insetPadding: const EdgeInsets.symmetric(horizontal: OideaSpace.space4, vertical: OideaSpace.space6),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 480),
          child: SizedBox(
            height: height,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(
                      OideaSpace.space5, OideaSpace.space3, OideaSpace.space3, OideaSpace.space2),
                  child: Row(
                    children: [
                      Expanded(
                        child: Semantics(
                          header: true,
                          child: Text(title, style: OideaType.bodyLg.copyWith(fontWeight: FontWeight.w700)),
                        ),
                      ),
                      ChatIconButton(icon: Icons.close, label: '關閉', onPressed: () => Navigator.pop(context)),
                    ],
                  ),
                ),
                Flexible(fit: height == null ? FlexFit.loose : FlexFit.tight, child: child),
                if (actions.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.all(OideaSpace.space4),
                    child: Row(
                      mainAxisAlignment: MainAxisAlignment.end,
                      children: [
                        for (final (i, action) in actions.indexed) ...[
                          if (i > 0) const SizedBox(width: OideaSpace.space2),
                          action,
                        ],
                      ],
                    ),
                  ),
              ],
            ),
          ),
        ),
      );
}

/// 對話框裡的錯誤說明。
class InlineError extends StatelessWidget {
  const InlineError(this.message, {super.key});
  final String message;

  @override
  Widget build(BuildContext context) => Semantics(
        liveRegion: true,
        child: Row(
          children: [
            Icon(Icons.error_outline, size: OideaSize.iconSm, color: context.dangerText),
            const SizedBox(width: OideaSpace.space15),
            Expanded(child: Text(message, style: OideaType.bodySm.copyWith(color: context.dangerText))),
          ],
        ),
      );
}

/// 在 [context] 那個元件旁邊浮出一塊小視窗，點外面或按 Esc 關閉。
Future<T?> showPopover<T>(BuildContext context, {required Size size, required WidgetBuilder builder}) {
  final box = context.findRenderObject()! as RenderBox;
  final anchor = box.localToGlobal(Offset.zero) & box.size;
  return showGeneralDialog<T>(
    context: context,
    barrierDismissible: true,
    barrierLabel: '關閉',
    barrierColor: Colors.transparent,
    transitionDuration: const Duration(milliseconds: 80),
    pageBuilder: (context, _, __) => CustomSingleChildLayout(
      delegate: _BesideAnchor(anchor, size),
      child: Material(
        elevation: 6,
        color: Theme.of(context).colorScheme.surface,
        borderRadius: OideaRadius.lgAll,
        clipBehavior: Clip.antiAlias,
        child: builder(context),
      ),
    ),
  );
}

/// 優先放在上方、靠右對齊；放不下就換邊，不超出畫面。
class _BesideAnchor extends SingleChildLayoutDelegate {
  const _BesideAnchor(this.anchor, this.size);

  static const _margin = OideaSpace.space2;

  final Rect anchor;
  final Size size;

  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) => BoxConstraints.tight(Size(
        math.min(size.width, constraints.maxWidth - _margin * 2),
        math.min(size.height, constraints.maxHeight - _margin * 2),
      ));

  @override
  Offset getPositionForChild(Size area, Size child) {
    final above = anchor.top - child.height - OideaSpace.space1;
    final y = above >= _margin ? above : anchor.bottom + OideaSpace.space1;
    return Offset(
      (anchor.right - child.width).clamp(_margin, area.width - child.width - _margin),
      y.clamp(_margin, area.height - child.height - _margin),
    );
  }

  @override
  bool shouldRelayout(_BesideAnchor old) => old.anchor != anchor || old.size != size;
}
