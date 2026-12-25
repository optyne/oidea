import { storableText } from '../channels/chat-text';

// 列表接口的網址參數：什麼都可能傳進來（重複的參數會變成陣列）。認不得就當作沒給，不算錯。

export const textParam = (value: unknown): string | null =>
  typeof value === 'string' ? storableText(value) || null : null;

export const limitParam = (value: unknown, fallback: number, max = 100): number => {
  const limit = Math.trunc(Number(textParam(value) ?? fallback));
  return Number.isNaN(limit) ? fallback : Math.min(Math.max(limit, 1), max);
};

export const timeParam = (value: unknown): Date | null => {
  const time = new Date(textParam(value) ?? NaN);
  const year = time.getUTCFullYear();
  // 太離譜的年份資料庫存不下，查詢會出錯
  return year >= 1970 && year <= 9999 ? time : null;
};
