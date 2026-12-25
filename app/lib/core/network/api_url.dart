import 'api_client.dart';

/// 後端給的檔案、縮圖網址是相對於 `/api` 的簽章網址（例：`/files/<id>/content?exp=…&sig=…`），
/// 補上 API 主機後才能放進圖片元件或開新分頁。已經是完整網址就原樣回傳；空值回 null。
///
/// [baseUrl] 只給測試用，預設是目前設定的 API 位址（結尾一定有 `/`）。
String? resolveApiUrl(String? path, {String? baseUrl}) {
  if (path == null || path.isEmpty) return null;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  final base = baseUrl ?? resolvedRestBaseUrl();
  return '$base${path.startsWith('/') ? path.substring(1) : path}';
}
