import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';

/// 未讀數字。[urgent] 是紅色，表示有人點名找你。
class CountBadge extends StatelessWidget {
  const CountBadge(this.count, {super.key, this.urgent = false, this.onDark = false});

  final int count;
  final bool urgent;

  /// 放在深色側欄上。
  final bool onDark;

  @override
  Widget build(BuildContext context) {
    final dark = onDark || Theme.of(context).brightness == Brightness.dark;
    return ExcludeSemantics(
      child: Container(
        constraints: const BoxConstraints(minWidth: 20),
        padding: const EdgeInsets.symmetric(horizontal: OideaSpace.space15, vertical: 1),
        decoration: BoxDecoration(
          color: urgent ? OideaTokens.danger : (dark ? const Color(0x33FFFFFF) : const Color(0x1F0D0D1F)),
          borderRadius: BorderRadius.circular(OideaRadius.full),
        ),
        child: Text(
          count > 99 ? '99+' : '$count',
          textAlign: TextAlign.center,
          style: OideaType.caption.copyWith(
            color: urgent || dark ? Colors.white : OideaTokens.lightTextPrimary,
            fontWeight: FontWeight.w700,
          ),
        ),
      ),
    );
  }
}
