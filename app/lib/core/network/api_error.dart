import 'package:dio/dio.dart';

/// 後端沒附中文說明時的備用文字（鍵是回應裡的 `code`）。
const _messageByCode = {
  'channel_name_taken': '已經有同名的頻道了',
  'cannot_leave_default': '這是全公司的頻道，不能離開或刪除',
  'cannot_modify_dm': '私訊不能這樣修改',
  'invalid_members': '選到的人已經不在這個工作空間',
  'empty_message': '訊息不能是空的',
  'invalid_parent': '原本的訊息已經不在了，沒辦法回覆',
  'invalid_files': '附件已經失效，請重新上傳',
  'file_too_large': '檔案太大，沒辦法上傳',
  'file_in_use': '這是訊息裡唯一的內容，請直接刪除那則訊息',
};

final _cjk = RegExp(r'[一-鿿]');

/// 把 API 例外轉成給人看的一句話；例外原文與英文訊息一律不出現在畫面上。
String apiErrorMessage(Object error, {String fallback = '發生錯誤，請稍後再試'}) {
  if (error is! DioException) return fallback;

  final data = error.response?.data;
  if (data is Map) {
    final message = data['message'];
    if (message is String && _cjk.hasMatch(message)) return message;
    final known = _messageByCode[data['code']];
    if (known != null) return known;
  }

  final status = error.response?.statusCode;
  switch (status) {
    case 401:
      return '登入已過期，請重新登入';
    case 403:
      return '你沒有權限這麼做';
    case 404:
      return '找不到資料，可能已經被刪除';
    case 413:
      return '檔案太大，沒辦法上傳';
    case 429:
      return '操作太頻繁，請稍等一下再試';
  }
  if (status != null) return status >= 500 ? '伺服器暫時無法處理，請稍後再試' : fallback;

  return switch (error.type) {
    DioExceptionType.connectionTimeout ||
    DioExceptionType.sendTimeout ||
    DioExceptionType.receiveTimeout =>
      '連線逾時，請再試一次',
    DioExceptionType.connectionError => '連不上伺服器，請檢查網路',
    _ => fallback,
  };
}

/// 連不上、逾時、太頻繁或後端正在更新：等一下再試就可能會好。
bool isTemporary(Object error) {
  if (error is! DioException) return false;
  final status = error.response?.statusCode;
  return status == null ? error.type != DioExceptionType.cancel : status == 429 || status >= 500;
}

/// 沒有權限或已經不存在：重試也沒有用。
bool isGone(Object error) =>
    error is DioException && (error.response?.statusCode == 403 || error.response?.statusCode == 404);
