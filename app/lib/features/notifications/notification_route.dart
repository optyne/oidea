import '../../core/network/api_client.dart';
import '../chat/models/chat_link.dart';

/// 通知點了要開哪一頁。
///
/// 後端的連結有些不是前端的路由（例如 `/tasks/<id>`、`/expenses/<id>`），在這裡換成對的；
/// 沒有對應的頁面回 null，那則通知就只能標成已讀。
Future<String?> notificationRoute(String? link, ApiClient api, {required bool meetingsEnabled}) async {
  final uri = link == null ? null : Uri.tryParse(link);
  if (uri == null || uri.hasAuthority || !uri.path.startsWith('/')) return null;
  if (parseChatLink(link) != null) return link;

  switch (uri.pathSegments) {
    case ['projects', 'board', _, ...]:
      return link;
    case ['tasks', final id] || ['project', 'task', final id]:
      final projectId = (await api.getTask(id))['projectId'];
      return projectId is String ? '/projects/board/$projectId/task/$id' : null;
    case ['attendance', 'leaves', ...]:
      return '/erp/leaves';
    case ['expenses', ...]:
      return '/erp/expenses';
    case ['meeting', ...]:
      return meetingsEnabled ? '/meetings' : null;
  }
  return null;
}
