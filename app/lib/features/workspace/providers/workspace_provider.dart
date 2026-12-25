import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_error.dart';

/// 未登入或請求失敗時回傳空列表（避免與 [authStateProvider] 循環依賴）。
/// 網路不穩或後端正在更新時先再試三次，免得有人以為自己沒有工作空間。
final workspacesProvider = FutureProvider<List<dynamic>>((ref) async {
  final api = ref.watch(apiClientProvider);
  for (var wait = 1;; wait *= 2) {
    try {
      return await api.getWorkspaces();
    } catch (e) {
      if (!isTemporary(e) || wait > 4) return [];
      await Future<void>.delayed(Duration(seconds: wait));
    }
  }
});

final currentWorkspaceIdProvider = StateProvider<String?>((ref) => null);
