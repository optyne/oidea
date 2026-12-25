/**
 * 共用 @mention 解析：處理兩種格式
 *   - 結構化 `@[Name](userId)` —— autocomplete 產生，userId 精確；`@[所有人](all)` 是頻道全部成員
 *   - 舊式 `@username` —— 純文字
 *
 * 純邏輯，無 DB 呼叫；DB 反查與成員驗證由 caller 處理。
 */

/** `@[所有人](all)` 的 id 位置。 */
export const MENTION_EVERYONE_ID = 'all';

/** 通知預覽最多幾個字。 */
const PREVIEW_LENGTH = 140;

/**
 * 舊式 `@username`。前面不能緊接著英數或 `.`、`+`、`-`、`/`（那是 email 或網址的一部分，不是提及）；
 * 帳號裡可以有 `.` 與 `-`，但句尾的標點不算在帳號裡（`@amy.` 是提到 amy）。
 */
const USERNAME = /(?<![A-Za-z0-9_.+/-])@([A-Za-z0-9_][A-Za-z0-9_.-]{0,31})/g;

/** 名稱裡可以有方括號（`@[Amy [PM]](id)`），但不跨過另一個 `@[`。 */
const STRUCTURED = /@\[((?:(?!@\[|\]\().)+)\]\(([^)]+)\)/g;

export interface MentionTokens {
  structuredIds: string[];
  usernames: string[];
  /** 有沒有提到「所有人」。 */
  everyone: boolean;
}

export function extractMentionTokens(content: string): MentionTokens {
  if (!content) return { structuredIds: [], usernames: [], everyone: false };

  const ids = new Set(Array.from(content.matchAll(STRUCTURED), (m) => m[2]));
  const everyone = ids.delete(MENTION_EVERYONE_ID);

  // 把結構化段從文字挖掉，避免 `@[John](uid)` 裡的 `John` 被當作 username 比對
  const withoutStructured = content.replace(STRUCTURED, ' ');
  const usernames = Array.from(
    new Set(
      Array.from(withoutStructured.matchAll(USERNAME), (m) => m[1].replace(/[.-]+$/, '')).filter(
        (name) => name.length >= 2,
      ),
    ),
  );

  return { structuredIds: [...ids], usernames, everyone };
}

/** 通知預覽用：把 `@[Name](uid)` 原始 token 換回 `@Name`，使用者看不到 uid。 */
export function stripMentionTokensForPreview(content: string): string {
  return content.replace(STRUCTURED, '@$1');
}

/** 通知裡的內容預覽。照字截斷，不會把表情符號切成一半：半個字元寫不進資料庫。 */
export function toPreview(content: string): string {
  return Array.from(stripMentionTokensForPreview(content).trim()).slice(0, PREVIEW_LENGTH).join('');
}
