import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../whiteboard/canvas_bridge.dart';

/// 沒有設定網頁版網址時給使用者看的說明。
const kInviteNotConfiguredMessage = '尚未設定網頁版網址，無法產生邀請連結。\n請管理員在建置 App 時設定 WEB_BASE_URL。';

/// 邀請連結要指到哪個網頁版。
///
/// 有 `WEB_BASE_URL`（或推得出來，見 [resolveWebAppUrl]）就用它；沒有的話，網頁版用自己現在的網址，
/// 其他平台是 null：不可以在沒設定時把人帶到別人的主機。
Uri? resolveInviteBase({
  bool isWeb = kIsWeb,
  Uri? current,
  String webBaseUrl = kWebBaseUrlDefine,
  String canvasUrl = kCanvasUrlDefine,
}) {
  final configured = resolveWebAppUrl(canvasUrl: canvasUrl, webBaseUrl: webBaseUrl);
  if (configured != null || !isWeb) return configured;
  final here = current ?? Uri.base;
  if (!const {'http', 'https'}.contains(here.scheme) || here.host.isEmpty) return null;
  return Uri(
    scheme: here.scheme,
    host: here.host,
    port: here.hasPort ? here.port : null,
    path: here.path.isEmpty ? '/' : here.path,
  );
}

/// 邀請連結（網頁版用 hash 路由，所以是 `…/#/invite/<token>`）。
String inviteLink(Uri webApp, String token) =>
    webApp.replace(fragment: '/invite/${Uri.encodeComponent(token)}').toString();

/// 這個 App 的邀請連結指到哪裡；null 是沒有設定。
final inviteBaseProvider = Provider<Uri?>((ref) => resolveInviteBase());
