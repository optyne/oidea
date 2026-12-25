/// 提及的寫法，跟後端 `backend/src/common/mentions.util.ts` 一致：
///   - `@[顯示名稱](使用者 id)`：從選單挑的，精確
///   - `@username`：舊式純文字
///   - `@[所有人](all)`：頻道目前的成員
library;

const mentionAllId = 'all';
const mentionAllName = '所有人';

final mentionPattern = RegExp(r'@\[([^\]]+)\]\(([^)]+)\)');
final _usernamePattern = RegExp(r'@([A-Za-z0-9_]{2,32})');

/// 組出一個提及。名字裡的中括號會破壞格式，直接拿掉。
String mentionMarkup(String displayName, String userId) {
  final name = displayName.replaceAll(RegExp(r'[\[\]]'), '').trim();
  return '@[${name.isEmpty ? '成員' : name}]($userId)';
}

/// 把 `@[名稱](id)` 換回 `@名稱`，給人看的地方不出現 id。
String plainMentions(String content) => content.replaceAllMapped(mentionPattern, (m) => '@${m[1]}');

/// 這段文字有沒有提到我（含 @所有人）。
bool mentionsMe(String? content, {required String userId, String? username}) {
  if (content == null || content.isEmpty) return false;
  for (final m in mentionPattern.allMatches(content)) {
    if (m[2] == userId || m[2] == mentionAllId) return true;
  }
  if (username == null || username.isEmpty) return false;
  final rest = content.replaceAll(mentionPattern, ' ');
  return _usernamePattern.allMatches(rest).any((m) => m[1] == username);
}
