import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../core/network/api_error.dart';
import '../core/theme/app_theme.dart';

/// 在畫面下方說一句話。留出高度，不蓋住輸入框。
void showNotice(BuildContext context, String message, {SnackBarAction? action}) {
  final side = math.max(OideaSpace.space4, (MediaQuery.sizeOf(context).width - 440) / 2);
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
      content: Text(message),
      action: action,
      behavior: SnackBarBehavior.floating,
      margin: EdgeInsets.fromLTRB(side, 0, side, 104),
    ));
}

/// 做一件會打後端的事；失敗時說明原因。回傳有沒有成功。
Future<bool> tryAction(
  BuildContext context,
  Future<void> Function() action, {
  String fallback = '發生錯誤，請稍後再試',
}) async {
  try {
    await action();
    return true;
  } catch (e) {
    if (context.mounted) showNotice(context, apiErrorMessage(e, fallback: fallback));
    return false;
  }
}

/// 做之前先問一次。
Future<bool> confirm(
  BuildContext context, {
  required String title,
  required String message,
  required String action,
  bool danger = false,
}) async {
  final yes = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(title),
      content: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 380), child: Text(message)),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('取消')),
        FilledButton(
          autofocus: true,
          style: danger ? FilledButton.styleFrom(backgroundColor: OideaTokens.danger) : null,
          onPressed: () => Navigator.pop(context, true),
          child: Text(action),
        ),
      ],
    ),
  );
  return yes ?? false;
}
