/// 提及的寫法，跟後端 `backend/src/common/mentions.util.ts` 一致：
///   - `@[顯示名稱](使用者 id)`：從選單挑的，精確
///   - `@username`：舊式純文字
///   - `@[所有人](all)`：頻道目前的成員
library;

const mentionAllId = 'all';
const mentionAllName = '所有人';

final mentionPattern = RegExp(r'@\[([^\]]+)\]\(([^)]+)\)');

/// 舊式 `@username`。前面緊接著英數或 `.`、`+`、`-`、`/` 的是 email 或網址，不是提及；
/// 帳號裡可以有 `.` 與 `-`，但句尾的標點不算（`@amy.` 是提到 amy）。
///
/// 後端用的是 `(?<![A-Za-z0-9_.+/-])@(…)`；這裡把「前面那個字」寫成一般的群組，結果一樣
/// （上一個帳號的結尾一定是不能接 `@` 的字），舊版瀏覽器沒有 lookbehind 也能跑。
final _usernamePattern = RegExp(r'(?:^|[^A-Za-z0-9_.+/-])@([A-Za-z0-9_][A-Za-z0-9_.-]{0,31})');
final _trailingPunctuation = RegExp(r'[.-]+$');

/// 文字裡用舊式寫法提到的帳號（結構化的 `@[名稱](id)` 不算）。
Set<String> legacyMentionNames(String content) => {
      for (final m in _usernamePattern.allMatches(content.replaceAll(mentionPattern, ' ')))
        if (m[1]!.replaceAll(_trailingPunctuation, '') case final name when name.length >= 2) name,
    };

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
  return legacyMentionNames(content).contains(username);
}
