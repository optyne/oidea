/** 搜尋框的輸入：去掉頭尾空白，也拿掉 NUL（Postgres 的文字不能有這個字元，帶進查詢會變成 500）。 */
export function cleanQuery(raw: string): string {
  return raw.replace(/\0/g, '').trim();
}

/**
 * 把使用者輸入的字變成 LIKE 樣式裡的「就是這幾個字」。
 * Prisma 的 `contains`／`startsWith`／`endsWith` 不會替 `%`、`_`、`\` 加跳脫，直接傳會變成萬用字元。
 */
export function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}
