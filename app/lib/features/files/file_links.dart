import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/network/api_url.dart';
import '../auth/sso/sso_service.dart' show authConfigProvider;

/// 檔案網址與外觀的共用規則：聊天附件、檔案庫、任務附件、搜尋結果都用這一份。
///
/// 後端給的 `url` 是相對於 `/api` 的簽章網址（約 6～12 小時到期），
/// 一律經過 [resolveApiUrl] 才能放進圖片元件或開新分頁。

/// 能直接在畫面上預覽的圖片。後端只讓這幾種直接開，其他（含 SVG）一律當下載。
const _previewableImages = {'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'};

bool isPreviewableImage(String mime) => _previewableImages.contains(mime.toLowerCase());

/// 直接開啟用的完整網址；沒有網址回 null。
String? fileOpenUrl(String? url) => resolveApiUrl(url);

/// 下載用的完整網址：後面接 `download=1`（不在簽章範圍內）。
String? fileDownloadUrl(String? url) {
  final full = resolveApiUrl(url);
  if (full == null) return null;
  return full.contains('?') ? '$full&download=1' : '$full?download=1';
}

/// 簽章網址是不是已經到期（`exp` 是 Unix 秒）。看不出來就當作還能用。
bool isFileUrlExpired(String? url, {DateTime? now}) {
  if (url == null) return false;
  final exp = int.tryParse(Uri.tryParse(url)?.queryParameters['exp'] ?? '');
  if (exp == null) return false;
  return (now ?? DateTime.now()).millisecondsSinceEpoch >= exp * 1000;
}

/// 單一檔案的上傳上限：後端沒說（`GET /auth/config` 沒有 `maxUploadBytes`）時用的預設值，
/// 跟後端 `FILE_MAX_SIZE_MB` 的預設值一樣。
const maxUploadBytes = 50 * 1024 * 1024;

/// 現在的上傳上限：後端在 `GET /auth/config` 說了就照它的，還沒拿到或沒說就用 [maxUploadBytes]。
final maxUploadBytesProvider = Provider<int>(
  (ref) => ref.watch(authConfigProvider).valueOrNull?.maxUploadBytes ?? maxUploadBytes,
);

/// 檔案太大時給使用者看的說明；大小沒問題回 null。
/// 先在這裡擋下來，不用整個傳上去才被後端拒絕（413 file_too_large）。
String? uploadTooLargeMessage(int bytes, {int limit = maxUploadBytes}) {
  if (bytes <= limit) return null;
  const mb = 1024 * 1024;
  return '檔案太大，上限是 ${limit % mb == 0 ? '${limit ~/ mb} MB' : formatFileSize(limit)}';
}

String formatFileSize(int bytes) {
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
  if (bytes < 1024 * 1024 * 1024) return '${(bytes / 1024 / 1024).toStringAsFixed(1)} MB';
  return '${(bytes / 1024 / 1024 / 1024).toStringAsFixed(2)} GB';
}

bool _isSheet(String mime) => mime.contains('sheet') || mime.contains('excel') || mime.contains('csv');
bool _isSlides(String mime) => mime.contains('presentation') || mime.contains('powerpoint');
bool _isDocument(String mime) =>
    mime.contains('word') || mime.startsWith('text/') || mime.contains('opendocument');

IconData fileIcon(String mime) {
  if (mime.startsWith('image/')) return Icons.image_outlined;
  if (mime == 'application/pdf') return Icons.picture_as_pdf;
  if (mime.startsWith('video/')) return Icons.movie_outlined;
  if (mime.startsWith('audio/')) return Icons.music_note_outlined;
  if (_isSheet(mime)) return Icons.grid_on;
  if (_isSlides(mime)) return Icons.slideshow;
  if (_isDocument(mime)) return Icons.description_outlined;
  return Icons.insert_drive_file_outlined;
}

Color fileColor(String mime) {
  if (mime.startsWith('image/')) return const Color(0xFF10B981);
  if (mime == 'application/pdf') return const Color(0xFFEF4444);
  if (mime.startsWith('video/')) return const Color(0xFF8B5CF6);
  if (mime.startsWith('audio/')) return const Color(0xFFF59E0B);
  if (_isSheet(mime)) return const Color(0xFF059669);
  if (_isSlides(mime)) return const Color(0xFFDC2626);
  if (_isDocument(mime)) return const Color(0xFF2563EB);
  return const Color(0xFF6B7280);
}
