import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';

// 都用 autoDispose：別人也會改白板，離開再回來要拿新的。

final whiteboardsProvider = FutureProvider.autoDispose.family<List<dynamic>, String>((ref, workspaceId) async {
  final api = ref.watch(apiClientProvider);
  return api.getWhiteboards(workspaceId);
});

final whiteboardProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, boardId) async {
  final api = ref.watch(apiClientProvider);
  return api.getWhiteboard(boardId);
});

final whiteboardPagesProvider = FutureProvider.autoDispose.family<List<dynamic>, String>((ref, boardId) async {
  final api = ref.watch(apiClientProvider);
  return api.getWhiteboardPages(boardId);
});

/// 打開一個白板時進哪一頁。還沒有頁的白板，後端會在這時補上第一頁。
final entryPageProvider = FutureProvider.autoDispose.family<Map<String, dynamic>, String>((ref, boardId) async {
  final api = ref.watch(apiClientProvider);
  return entryPageOf(await api.getWhiteboardPages(boardId), canHandwrite: canEditHandwriting);
});

/// 進第一頁；第一頁是 iPad 手寫、這台裝置又不能編輯時，進第一個能畫的頁。
@visibleForTesting
Map<String, dynamic> entryPageOf(List<dynamic> pages, {required bool canHandwrite}) {
  final all = pages.cast<Map<String, dynamic>>();
  if (canHandwrite) return all.first;
  return all.firstWhere((page) => page['format'] == 'excalidraw', orElse: () => all.first);
}

/// 手寫頁（PencilKit）只有 iPhone／iPad 的 App 能編輯。
bool get canEditHandwriting => !kIsWeb && defaultTargetPlatform == TargetPlatform.iOS;

/// 目前開著的畫布。離開畫布的路由之前（返回、點側欄、瀏覽器上一頁）先問它可不可以走。
class OpenCanvas {
  Future<bool> Function()? onLeave;

  Future<bool> leave() async => await onLeave?.call() ?? true;
}

final openCanvasProvider = Provider<OpenCanvas>((ref) => OpenCanvas());

/// 白板打不開時給使用者看的說明。
String whiteboardErrorMessage(Object error) =>
    switch (error is DioException ? error.response?.statusCode : null) {
      403 => '你不在這個白板的工作空間裡，沒有權限查看。',
      404 => '這個白板已經被刪除，或網址不正確。',
      _ => '讀取失敗，請確認網路後再試一次。',
    };
