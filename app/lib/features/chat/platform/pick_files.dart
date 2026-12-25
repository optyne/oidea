import 'package:file_picker/file_picker.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'page_host.dart';

/// 開啟系統的選檔視窗，可以一次選好幾個；取消時回空的。測試可以換掉。
final pickFilesProvider = Provider<Future<List<PickedFile>> Function()>((ref) => () async {
      final result = await FilePicker.platform.pickFiles(allowMultiple: true, withData: true);
      return [
        for (final f in result?.files ?? const <PlatformFile>[])
          PickedFile(name: f.name, bytes: f.bytes, mimeType: _imageTypes[f.extension?.toLowerCase()] ?? ''),
      ];
    });

/// 選檔視窗不給檔案類型。只有圖片需要知道，用來顯示縮圖。
const _imageTypes = {
  'png': 'image/png',
  'jpg': 'image/jpeg',
  'jpeg': 'image/jpeg',
  'gif': 'image/gif',
  'webp': 'image/webp',
  'avif': 'image/avif',
};
