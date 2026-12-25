import { createHmac, timingSafeEqual } from 'crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Clock } from '../common/clock';

/** 網址至少還有這麼久才到期。 */
const MIN_TTL_SECONDS = 6 * 3600;
/** 到期時間對齊到這個間隔，同一段時間內簽出來的網址完全相同，瀏覽器才快取得到。 */
const WINDOW_SECONDS = 6 * 3600;

/**
 * 有期限的簽章網址：圖片標籤與下載連結帶不了登入標頭，改用網址上的簽章證明「後端允許看這個路徑」。
 *
 * - 產生網址的人必須先檢查過權限；拿到網址的人在到期前（6～12 小時）都打得開。
 * - `path` 是相對於 `/api` 的路徑（例如 `/files/<id>/content`），不含 query。簽章只對這個路徑有效。
 * - 金鑰由 JWT_SECRET 衍生，換掉 JWT_SECRET 舊網址就全部失效。
 */
@Injectable()
export class UrlSigner {
  private readonly key: Buffer;

  constructor(
    config: ConfigService,
    private readonly clock: Clock,
  ) {
    const secret = config.get<string>('JWT_SECRET');
    if (!secret) throw new Error('JWT_SECRET is required to sign file URLs');
    this.key = createHmac('sha256', secret).update('oidea:signed-url:v1').digest();
  }

  /** 回傳 `path?exp=…&sig=…`；`extra` 會接在後面，但不在簽章範圍內（只放不影響權限的參數）。 */
  sign(path: string, extra: Record<string, string> = {}): string {
    const now = Math.floor(this.clock.now().getTime() / 1000);
    const exp = Math.ceil((now + MIN_TTL_SECONDS) / WINDOW_SECONDS) * WINDOW_SECONDS;
    const query = new URLSearchParams({ exp: String(exp), sig: this.mac(path, exp), ...extra });
    return `${path}?${query.toString()}`;
  }

  verify(path: string, exp: unknown, sig: unknown): boolean {
    if (typeof exp !== 'string' || !/^\d{1,12}$/.test(exp) || typeof sig !== 'string') return false;
    if (Number(exp) * 1000 <= this.clock.now().getTime()) return false;
    const expected = Buffer.from(this.mac(path, Number(exp)));
    const given = Buffer.from(sig);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private mac(path: string, exp: number): string {
    return createHmac('sha256', this.key).update(`${path}\n${exp}`).digest('base64url');
  }
}
