import 'package:flutter/material.dart';

import 'app_theme.dart';

/// 依目前是亮色或暗色挑設計規範裡的顏色。
extension ContextColors on BuildContext {
  bool get isDark => Theme.of(this).brightness == Brightness.dark;
  Color get mutedText => isDark ? OideaTokens.darkTextSecondary : OideaTokens.lightTextSecondary;
  Color get hairline => isDark ? OideaTokens.darkBorder : OideaTokens.lightBorder;
  Color get hoverFill => isDark ? OideaTokens.darkMsgHover : OideaTokens.lightMsgHover;
  Color get softFill => isDark ? OideaTokens.darkColBg : OideaTokens.lightColBg;
  Color get dangerText => isDark ? OideaTokens.dangerTextDark : OideaTokens.dangerText;
}
