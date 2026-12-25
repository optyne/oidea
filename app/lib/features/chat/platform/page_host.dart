import 'dart:typed_data';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'page_host_stub.dart' if (dart.library.js_interop) 'page_host_web.dart' as impl;

final pageHostProvider = Provider<PageHost>((ref) {
  final host = impl.createPageHost();
  ref.onDispose(host.dispose);
  return host;
});

/// 桌面通知的授權狀態。
enum DesktopNotice {
  /// 這個平台或瀏覽器沒有這個功能。
  unsupported,

  /// 還沒問過使用者。
  notAsked,
  allowed,

  /// 使用者擋掉了；只能自己到瀏覽器設定裡打開。
  blocked,
}

/// 使用者貼上、拖進來或挑選的檔案。
@immutable
class PickedFile {
  const PickedFile({required this.name, required this.bytes, this.mimeType = ''});

  final String name;

  /// null 表示讀不到，例如拖進來的是資料夾，或檔案大到放不進記憶體。
  final Uint8List? bytes;
  final String mimeType;
}

/// 拖曳檔案的進行狀態。[position] 是視窗座標；[files] 只有放開時才有。
@immutable
class FileDrag {
  const FileDrag({this.position, this.files});

  /// 拖出視窗了。
  static const FileDrag ended = FileDrag();

  final Offset? position;
  final List<PickedFile>? files;
}

typedef Unsubscribe = void Function();

/// 瀏覽器分頁才有的能力。手機與桌面版用 `page_host_stub.dart`，沒有的功能就安靜地不做事。
abstract class PageHost {
  /// 使用者正在看這個分頁（看得到，而且視窗有焦點）。
  bool get isForeground;
  Unsubscribe onForegroundChange(VoidCallback callback);

  DesktopNotice get desktopNotice;

  /// 只能在使用者按下按鈕時呼叫，瀏覽器才會跳出詢問。
  Future<DesktopNotice> askForDesktopNotice();

  /// [tag] 相同的通知只會留一則。點了會把這個分頁帶到前面，再呼叫 [onTap]。
  void showDesktopNotice({
    required String title,
    required String body,
    required String tag,
    required VoidCallback onTap,
  });

  /// 貼上的內容是檔案（例如截圖）時呼叫；貼上文字不受影響。
  Unsubscribe onPasteFiles(ValueChanged<List<PickedFile>> callback);

  /// 把檔案拖進視窗。註冊期間，放開檔案不會讓瀏覽器離開這個頁面去開那個檔案。
  Unsubscribe onFileDrag(ValueChanged<FileDrag> callback);

  void dispose();
}
