const DEFAULT_MAX_MB = 50;

/** 單檔大小上限（MB）。`FILE_MAX_SIZE_MB` 沒設或不是正數時用 50。上傳時擋、`GET /auth/config` 告訴 App 的是同一個數字。 */
export function maxUploadMb(raw: unknown): number {
  const mb = Number(raw);
  return Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_MB;
}
