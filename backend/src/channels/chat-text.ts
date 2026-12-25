/**
 * 讓使用者輸入的文字一定存得進 Postgres：拿掉 NUL，把落單的代理字元（表情符號被切成一半）換成 �。
 * 不處理的話，貼上一段壞掉的文字就會變成 500。
 */
export const storableText = (text: string): string => text.replace(/\0/g, '').replace(/\p{Cs}/gu, '\uFFFD');
