import { cleanFileName, contentDisposition, howToServe, legacyObjectKey, parseRange } from './file-content';

const DOWNLOAD = { contentType: 'application/octet-stream', inline: false };

describe('howToServe：哪些檔案可以直接打開', () => {
  it.each([
    ['image/png', 'a.png', 'image/png'],
    ['image/jpeg', 'IMG_0001.JPG', 'image/jpeg'],
    ['image/jpg', 'a.jpg', 'image/jpg'],
    ['image/gif', 'a.gif', 'image/gif'],
    ['image/webp', 'a.webp', 'image/webp'],
    ['image/avif', 'a.avif', 'image/avif'],
    ['IMAGE/PNG; foo=bar', 'a.png', 'image/png'],
    ['application/pdf', '報價單.pdf', 'application/pdf'],
    ['audio/mpeg', 'a.mp3', 'audio/mpeg'],
    ['audio/x-m4a', '錄音.m4a', 'audio/x-m4a'],
    ['video/mp4', 'a.mp4', 'video/mp4'],
    ['video/quicktime', 'a.mov', 'video/quicktime'],
    ['text/plain', '說明.txt', 'text/plain; charset=utf-8'],
    ['text/plain', 'README', 'text/plain; charset=utf-8'],
    // 兩種都是點陣圖，只是副檔名取錯：照樣看得到
    ['image/webp', 'photo.jpg', 'image/webp'],
    // 沒有副檔名、或點後面不是副檔名
    ['image/png', '截圖', 'image/png'],
    ['image/png', '截圖 2026.12.25', 'image/png'],
  ])('%s／%s → 直接開（%s）', (type, name, contentType) => {
    expect(howToServe(type, name)).toEqual({ contentType, inline: true });
  });

  it.each([
    ['image/svg+xml', 'logo.svg'],
    ['text/html', 'index.html'],
    ['application/xhtml+xml', 'a.xhtml'],
    ['text/xml', 'a.xml'],
    ['text/javascript', 'a.js'],
    ['image/heic', 'a.heic'],
    ['application/zip', 'a.zip'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '合約.docx'],
    ['application/octet-stream', 'a.bin'],
    ['', 'a.png'],
    // 內容型別說是安全的，副檔名卻是會執行程式的格式
    ['image/png', 'evil.svg'],
    ['image/png', 'evil.HTML'],
    ['text/plain', 'evil.html'],
    ['application/pdf', 'evil.htm'],
    // 副檔名是圖片，內容型別亂寫
    ['text/html', 'photo.png'],
    ['image/svg+xml', 'photo.png'],
    ['application/x-msdownload', 'photo.jpg'],
    ['garbage', 'photo.png'],
    ['image/png, text/html', 'photo.png'],
    ['application/pdf', 'photo.png'],
    ['video/mp4', 'photo.jpg'],
    // 沒寫或寫壞內容型別時，上傳套件會填 text/plain
    ['text/plain', 'photo.png'],
    ['text/plain', '合約.docx'],
    // 影音的子型別不能夾帶別的東西
    ['video/mp4\r\nX-Evil: 1', 'a.mp4'],
    ['audio/<script>', 'a.mp3'],
  ])('%s／%s → 一律下載', (type, name) => {
    expect(howToServe(type, name)).toEqual(DOWNLOAD);
  });
});

describe('contentDisposition：檔名不能改變標頭', () => {
  /** 照 RFC 6266 拆回來，跟瀏覽器一樣以 filename* 為準。 */
  const decode = (header: string) => decodeURIComponent(/filename\*=UTF-8''([^;]*)$/.exec(header)![1]);

  it.each([
    '報價單 2026-12（最終版）.pdf',
    '生日🎂蛋糕👩‍👩‍👧.png',
    'Ünïcödé naïve.txt',
    '100% (final) *new* it\'s #1 & more; ok.txt',
    'a+b=c.txt',
  ])('%s 原樣還原', (name) => {
    expect(decode(contentDisposition('inline', name))).toBe(name);
  });

  it.each([
    'a"; filename="evil.exe',
    'a\r\nSet-Cookie: x=1\r\n\r\n<script>.txt',
    'a\nb.txt',
    'a;b;filename*=UTF-8\'\'evil.exe',
    'back\\slash".txt',
  ])('惡意檔名 %j：整個標頭仍是三段，沒有換行、沒有多出來的參數', (name) => {
    const header = contentDisposition('attachment', name);
    expect(header).toMatch(/^attachment; filename="[^"\\;%\r\n]*"; filename\*=UTF-8''[A-Za-z0-9!#$&+\-.^_`|~%]*$/);
    expect(header).toMatch(/^[\x20-\x7e]*$/);
    // 換行拿掉，其他字元都在
    expect(decode(header)).toBe(name.replace(/[\r\n]/g, ''));
  });
});

describe('cleanFileName', () => {
  it('一般檔名不動，連頭尾空白也不動', () => {
    for (const name of ['報價單.pdf', '👩‍👩‍👧.png', ' a .txt', 'é.txt', '𠮷野家.txt']) expect(cleanFileName(name)).toBe(name);
  });

  it('拿掉控制字元與落單的代理字元（資料庫存不進去）；整個都不能用時給一個名字', () => {
    expect(cleanFileName('a\u0000b\r\n\u007f.txt')).toBe('ab.txt');
    expect(cleanFileName('a\ud800b.txt')).toBe('ab.txt');
    expect(cleanFileName('\u0000')).toBe('file');
    expect(cleanFileName('')).toBe('file');
  });
});

describe('parseRange', () => {
  it.each([
    ['bytes=0-3', { start: 0, end: 3 }],
    ['bytes=4-', { start: 4, end: 9 }],
    ['bytes=-3', { start: 7, end: 9 }],
    ['bytes=-100', { start: 0, end: 9 }],
    ['bytes=5-999', { start: 5, end: 9 }],
    ['bytes=9-9', { start: 9, end: 9 }],
    ['Bytes=0-0', { start: 0, end: 0 }],
  ])('%s（檔案 10 個位元組）', (header, expected) => {
    expect(parseRange(header, 10)).toEqual(expected);
  });

  it.each(['bytes=10-', 'bytes=10-20', 'bytes=999999999999999999999-', 'bytes=-0'])('%s 超出範圍', (header) => {
    expect(parseRange(header, 10)).toBe('unsatisfiable');
  });

  it.each([undefined, '', 'bytes', 'bytes=', 'bytes=-', 'bytes=a-b', 'bytes=3-1', 'bytes=20-15', 'items=0-3', 'bytes=0-1,4-5', 'bytes=0x1-3', 'bytes=1.5-3'])(
    '%p 當作沒帶',
    (header) => {
      expect(parseRange(header, 10)).toBeNull();
    },
  );

  it('空檔案沒有範圍可言', () => {
    expect(parseRange('bytes=0-', 0)).toBeNull();
  });
});

describe('legacyObjectKey：從舊網址反推物件路徑', () => {
  it.each([
    ['minio:9000/oidea-uploads/ws-1/1-a.png', 'oidea-uploads', 'ws-1/1-a.png'],
    // 舊網址是字串直接接起來的，沒有編碼過：原樣取用，不可以解碼
    ['minio:9000/oidea-uploads/ws-1/1-100%25 折扣 #1?.png', 'oidea-uploads', 'ws-1/1-100%25 折扣 #1?.png'],
    ['minio:9000/公司 檔案#1%20/ws-1/1-中文 檔名.png', '公司 檔案#1%20', 'ws-1/1-中文 檔名.png'],
    // 路徑裡又出現一次 bucket 名稱
    ['minio:9000/files/ws-1/1-/files/x.png', 'files', 'ws-1/1-/files/x.png'],
    // 當時沒設環境變數
    ['undefined:undefined/oidea-uploads/ws-1/1-a.png', 'oidea-uploads', 'ws-1/1-a.png'],
  ])('%s', (url, bucket, key) => {
    expect(legacyObjectKey(url, bucket)).toBe(key);
  });

  it.each([
    ['', 'b'],
    ['minio:9000', 'b'],
    ['minio:9000/other/ws-1/a.png', 'b'],
    ['minio:9000/bb/ws-1/a.png', 'b'],
    ['minio:9000/b/', 'b'],
    ['minio:9000/x/b/ws-1/a.png', 'b'],
  ])('%j 反推不出來', (url, bucket) => {
    expect(legacyObjectKey(url, bucket)).toBeNull();
  });
});
