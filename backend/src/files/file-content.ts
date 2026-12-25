import { extname } from 'path';

/** 檔案內容接口用到的純函式：檔名、回應標頭、`Range`、舊檔的物件路徑。 */

/** 拿掉控制字元（換行、NUL…）與落單的代理字元：資料庫存不進去，也不可以出現在回應標頭。 */
export function cleanFileName(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Cs}]/gu, '') || 'file';
}

type Kind = 'image' | 'pdf' | 'media' | 'text';

/** 可以直接在瀏覽器打開的內容型別。SVG 與 HTML 會執行程式，不在裡面。 */
function inlineKind(type: string): Kind | null {
  if (/^image\/(png|jpe?g|gif|webp|avif)$/.test(type)) return 'image';
  if (type === 'application/pdf') return 'pdf';
  if (/^(audio|video)\/[a-z0-9.+-]+$/.test(type)) return 'media';
  if (type === 'text/plain') return 'text';
  return null;
}

/** 認得的副檔名。`active` 是會執行程式的格式，跟哪一種內容型別都對不上。 */
const EXTENSIONS: Record<Kind | 'active', string> = {
  image: 'png jpg jpeg jpe jfif gif webp avif bmp ico tif tiff heic heif',
  pdf: 'pdf',
  media: 'mp3 m4a m4b aac wav ogg oga opus flac weba mp4 m4v mov webm ogv mkv avi 3gp',
  text: 'txt text log md csv tsv ini conf cfg json yaml yml sql',
  active: 'svg svgz html htm xhtml xht shtml mht mhtml xml xsl xslt js mjs',
};
const KIND_OF_EXTENSION = new Map<string, string>(
  Object.entries(EXTENSIONS).flatMap(([kind, list]) => list.split(' ').map((ext) => [`.${ext}`, kind] as const)),
);

/**
 * 這個檔案要用什麼內容型別回應、能不能直接打開。
 *
 * 內容型別是上傳的人自己報的，所以只認白名單，而且副檔名要對得上（`photo.png` 報成 PDF 就當下載）；
 * 其他一律 `application/octet-stream` 當下載。純文字更嚴：沒寫或寫壞內容型別時，上傳套件會填 text/plain，
 * 所以要沒有副檔名、或真的是文字檔的副檔名才直接開。
 */
export function howToServe(fileType: string, fileName: string): { contentType: string; inline: boolean } {
  const type = fileType.split(';')[0].trim().toLowerCase();
  const kind = inlineKind(type);
  const extension = extname(fileName).toLowerCase();
  const expected = KIND_OF_EXTENSION.get(extension);
  const matches = kind === 'text' ? extension === '' || expected === 'text' : expected === undefined || expected === kind;
  if (!kind || !matches) return { contentType: 'application/octet-stream', inline: false };
  return { contentType: kind === 'text' ? 'text/plain; charset=utf-8' : type, inline: true };
}

/**
 * `Content-Disposition`。真正的檔名放在 `filename*=UTF-8''…`（RFC 6266，瀏覽器以它為準）；
 * `filename="…"` 只給看不懂的舊程式用，所有可能被當成語法的字元都換成底線。
 */
export function contentDisposition(kind: 'inline' | 'attachment', fileName: string): string {
  const name = cleanFileName(fileName);
  const fallback = name.replace(/[^\x20-\x7e]|["\\;%]/gu, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** 位元組位置，頭尾都包含在內。 */
export interface ByteRange {
  start: number;
  end: number;
}

/**
 * 解析 `Range` 標頭。`null` = 沒帶、格式錯誤、或一次要好幾段：照樣回整個檔（RFC 9110 允許）；
 * `'unsatisfiable'` = 格式對、但整段都在檔案後面（416）。
 */
export function parseRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? '');
  if (!match || size === 0) return null;
  const [, first, last] = match;
  if (first === '') {
    if (last === '') return null;
    // `bytes=-N`：最後 N 個位元組
    return Number(last) === 0 ? 'unsatisfiable' : { start: Math.max(size - Number(last), 0), end: size - 1 };
  }
  const start = Number(first);
  if (last !== '' && Number(last) < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end: last === '' ? size - 1 : Math.min(Number(last), size - 1) };
}

/**
 * 2026-12-25 以前的舊檔沒有 `objectKey`，從舊網址 `主機:埠/<bucket>/<路徑>` 取出物件路徑；
 * 對不上目前的 bucket 就回 null。舊網址是把字串直接接起來的，沒有編碼過，所以路徑原樣取用、不可以解碼。
 */
export function legacyObjectKey(url: string, bucket: string): string | null {
  const slash = url.indexOf('/');
  const prefix = `/${bucket}/`;
  if (slash < 0 || !url.startsWith(prefix, slash)) return null;
  return url.slice(slash + prefix.length) || null;
}
