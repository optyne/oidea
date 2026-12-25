import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../auth/providers/auth_provider.dart';
import '../../workspace/providers/workspace_provider.dart';
import '../models/chat_models.dart';

/// 聊天的狀態屬於「誰、在哪個工作空間」。
///
/// 底下每個狀態都 watch 這個：登出、換人或換工作空間時全部重來，
/// 不會把前一個人的頻道與草稿留給下一個人。
typedef ChatScope = ({String userId, String workspaceId});

final chatScopeProvider = Provider<ChatScope?>((ref) {
  final userId = ref.watch(authStateProvider.select((s) => s.isAuthenticated ? s.userId : null));
  final workspaceId = ref.watch(currentWorkspaceIdProvider);
  if (userId == null || workspaceId == null) return null;
  return (userId: userId, workspaceId: workspaceId);
});

/// 自己的名字與頭像，先顯示的訊息用。改名不會讓聊天狀態重來。
final chatMeProvider = Provider<ChatUser>((ref) {
  final me = ref.watch(authStateProvider.select((s) => (s.userId, s.displayName, s.email, s.avatarUrl)));
  return ChatUser(id: me.$1 ?? '', displayName: me.$2 ?? me.$3 ?? '我', avatarUrl: me.$4);
});
