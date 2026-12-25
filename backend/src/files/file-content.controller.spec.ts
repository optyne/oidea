import { createServer, get as httpGet } from 'http';
import type { AddressInfo } from 'net';
import { pipeline, Readable } from 'stream';
import { Logger } from '@nestjs/common';
import { AllExceptionsFilter } from '../common/http-exception.filter';
import { filePathOf } from '../storage/file-presenter';
import type { StoredObject } from '../storage/storage.service';
import { UrlSigner } from '../storage/url-signer';
import { FilesModule } from './files.module';
import { fileNameOf, FilesApp, startFilesApp } from './testing/files-app';

/**
 * 檔案內容接口（不用登入、只看簽章）。這裡只需要「用 id 找到一列」，所以資料庫是一個 Map；
 * 跟權限有關的在 files.pg.spec.ts。
 */
describe('GET /files/:id/content', () => {
  let app: FilesApp;
  let signer: UrlSigner;
  const rows = new Map<string, Record<string, unknown>>();
  const findUnique = jest.fn(async ({ where }: any) => rows.get(where.id) ?? null);
  const CONTENT = Buffer.from('0123456789');

  /** 放一個檔案，回傳它的簽章網址。 */
  const addFile = (id: string, row: Record<string, unknown> = {}, body: Buffer = CONTENT) => {
    const file = {
      id,
      workspaceId: 'ws-1',
      fileName: 'a.png',
      fileType: 'image/png',
      fileSize: body.length,
      url: '',
      objectKey: `ws-1/${id}`,
      internal: false,
      deletedAt: null,
      ...row,
    };
    rows.set(id, file);
    if (file.objectKey) app.storage.objects.set(file.objectKey as string, body);
    return signer.sign(filePathOf(id));
  };

  beforeAll(async () => {
    app = await startFilesApp({ file: { findUnique } }, [FilesModule]);
    signer = app.app.get(UrlSigner, { strict: false });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    findUnique.mockClear();
    app.storage.opened.length = 0;
  });
  afterEach(() => jest.restoreAllMocks());

  describe('簽章', () => {
    it('不用登入就能打開，內容位元組相同', async () => {
      const res = await app.call(null, 'GET', addFile('ok'));
      expect(res.status).toBe(200);
      expect(res.bytes.equals(CONTENT)).toBe(true);
      expect(res.headers.get('content-length')).toBe('10');
      expect(res.headers.get('accept-ranges')).toBe('bytes');
    });

    it('少一個字、多一個字、改一個字、沒帶、拿 A 的簽章開 B：全部 403，而且不查資料庫', async () => {
      const a = addFile('file-a');
      const b = addFile('file-b');
      const flipped = a.slice(0, -1) + (a.endsWith('A') ? 'B' : 'A');
      for (const path of [
        a.slice(0, -1),
        `${a}A`,
        flipped,
        filePathOf('file-a'),
        `${filePathOf('file-a')}?exp=9999999999&sig=x`,
        `${filePathOf('file-a')}?${a.split('?')[1].split('&')[1]}`, // 只有 sig
        `${a}&sig=${new URLSearchParams(a.split('?')[1]).get('sig')}`, // 重複帶
        filePathOf('file-b') + '?' + a.split('?')[1],
        filePathOf('file-a') + '?' + b.split('?')[1],
        a.replace(/exp=(\d+)/, (_m, exp) => `exp=${Number(exp) + 21600}`), // 自己把期限往後改
      ]) {
        const res = await app.call(null, 'GET', path);
        expect([path, res.status]).toEqual([path, 403]);
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      }
      expect(findUnique).not.toHaveBeenCalled();
    });

    it('6 小時內有效；過期後 403', async () => {
      const url = addFile('expiring');
      app.clock.advance(6 * 3600_000 - 1000);
      expect((await app.call(null, 'GET', url)).status).toBe(200);
      app.clock.advance(6 * 3600_000 + 2000);
      expect((await app.call(null, 'GET', url)).status).toBe(403);
    });

    it('簽章對，但檔案不存在、已刪除、或物件不見了：404', async () => {
      const missing = signer.sign(filePathOf('no-such-file'));
      const deleted = addFile('deleted', { deletedAt: new Date() });
      const lost = addFile('lost');
      app.storage.objects.delete('ws-1/lost');
      for (const url of [missing, deleted, lost]) expect((await app.call(null, 'GET', url)).status).toBe(404);
    });
  });

  describe('舊檔（沒有 objectKey）', () => {
    it('從舊網址反推路徑，檔名有中文、空白、#、% 也拿得到', async () => {
      const key = 'ws-1/1700000000000-報價 100%25 #1?.png';
      app.storage.objects.set(key, CONTENT);
      const url = addFile('legacy', { objectKey: null, url: `minio:9000/test-bucket/${key}` });
      const res = await app.call(null, 'GET', url);
      expect(res.status).toBe(200);
      expect(res.bytes.equals(CONTENT)).toBe(true);
    });

    it('反推不出來 → 404', async () => {
      for (const [i, url] of ['', 'minio:9000/another-bucket/ws-1/a.png'].entries()) {
        const signed = addFile(`legacy-bad-${i}`, { objectKey: null, url });
        expect((await app.call(null, 'GET', signed)).status).toBe(404);
      }
    });
  });

  describe('標頭', () => {
    it('圖片可以直接開；帶 download=1 就當下載', async () => {
      const url = addFile('image', { fileName: '生日🎂.png' });
      const inline = await app.call(null, 'GET', url);
      expect(inline.headers.get('content-type')).toBe('image/png');
      expect(inline.headers.get('content-disposition')).toMatch(/^inline;/);
      expect(inline.headers.get('x-content-type-options')).toBe('nosniff');
      expect(fileNameOf(inline.headers)).toBe('生日🎂.png');

      const download = await app.call(null, 'GET', `${url}&download=1`);
      expect(download.headers.get('content-disposition')).toMatch(/^attachment;/);
      expect(fileNameOf(download.headers)).toBe('生日🎂.png');
    });

    it.each([
      ['svg', 'image/svg+xml', 'logo.svg'],
      ['html', 'text/html', 'index.html'],
      ['fake-image', 'text/html', 'photo.png'],
      ['no-type', 'text/plain', 'photo.png'],
      ['garbage', 'gar bage\r\nX-Evil: 1', 'photo.png'],
    ])('%s 一律當下載，不透露原本的內容型別', async (id, fileType, fileName) => {
      const res = await app.call(null, 'GET', addFile(id, { fileType, fileName }));
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-evil')).toBeNull();
    });

    it('檔名有換行、引號、分號：注入不了標頭，照樣下載得到', async () => {
      const fileName = 'a"; filename="evil.exe"\r\nX-Evil: 1\r\n\r\n<b>;.zip';
      const res = await app.call(null, 'GET', addFile('evil-name', { fileName, fileType: 'application/zip' }));
      expect(res.status).toBe(200);
      expect(res.headers.get('x-evil')).toBeNull();
      expect(res.bytes.equals(CONTENT)).toBe(true);
      expect(fileNameOf(res.headers)).toBe(fileName.replace(/[\r\n]/g, ''));
    });

    it('只給瀏覽器自己快取，而且不超過簽章到期', async () => {
      const url = addFile('cached');
      const exp = Number(new URLSearchParams(url.split('?')[1]).get('exp'));
      const left = exp - Math.ceil(app.clock.now().getTime() / 1000);
      const cacheControl = (await app.call(null, 'GET', url)).headers.get('cache-control');
      expect(cacheControl).toBe(`private, max-age=${left}`);
      expect(left).toBeGreaterThanOrEqual(6 * 3600 - 1);
    });
  });

  describe('Range', () => {
    it.each([
      ['bytes=2-5', '2345', 'bytes 2-5/10'],
      ['bytes=7-', '789', 'bytes 7-9/10'],
      ['bytes=-4', '6789', 'bytes 6-9/10'],
      ['bytes=8-100', '89', 'bytes 8-9/10'],
    ])('%s → 206', async (range, text, contentRange) => {
      const res = await app.call(null, 'GET', addFile('range'), { headers: { range } });
      expect(res.status).toBe(206);
      expect(res.bytes.toString()).toBe(text);
      expect(res.headers.get('content-range')).toBe(contentRange);
      expect(res.headers.get('content-length')).toBe(String(text.length));
    });

    it('超出範圍 → 416，附上檔案大小', async () => {
      const res = await app.call(null, 'GET', addFile('range'), { headers: { range: 'bytes=10-' } });
      expect(res.status).toBe(416);
      expect(res.headers.get('content-range')).toBe('bytes */10');
    });

    it.each(['bytes=abc', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1'])('格式錯誤 %s → 當作沒帶', async (range) => {
      const res = await app.call(null, 'GET', addFile('range'), { headers: { range } });
      expect(res.status).toBe(200);
      expect(res.bytes.equals(CONTENT)).toBe(true);
      expect(res.headers.get('content-range')).toBeNull();
    });

    it('空檔案也能下載', async () => {
      const url = addFile('empty', {}, Buffer.alloc(0));
      for (const headers of [{}, { range: 'bytes=0-' }]) {
        const res = await app.call(null, 'GET', url, { headers: headers as Record<string, string> });
        expect([res.status, res.bytes.length, res.headers.get('content-length')]).toEqual([200, 0, '0']);
      }
    });
  });

  it('HEAD 只回標頭，並且關掉物件儲存的串流', async () => {
    const res = await app.call(null, 'HEAD', addFile('head'));
    expect([res.status, res.bytes.length, res.headers.get('content-length')]).toEqual([200, 0, '10']);
    expect(app.storage.opened.map((s) => s.destroyed)).toEqual([true]);
  });

  describe('傳到一半斷線', () => {
    const until = async (condition: () => boolean) => {
      for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 10));
      return condition();
    };
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /** 假的物件儲存伺服器，內容一直有、不會結束。跟真的一樣是 HTTP：回應中途被關掉時，它自己也會丟 `aborted`。 */
    const source = createServer((_req, res) => {
      const endless = new Readable({
        read() {
          setTimeout(() => this.push(Buffer.alloc(16 * 1024)), 1);
        },
      });
      pipeline(endless, res, () => undefined);
    });
    const openObject = () =>
      new Promise<StoredObject>((resolve) =>
        httpGet({ host: '127.0.0.1', port: (source.address() as AddressInfo).port }, (stream) =>
          resolve({ stream, size: 1024 ** 3, contentType: 'x' }),
        ),
      );
    const open = (path: string) => httpGet({ host: '127.0.0.1', port: app.port, path: `/api${path}` });
    let filter: jest.SpyInstance;
    let warn: jest.SpyInstance;
    beforeAll(() => new Promise<void>((resolve) => source.listen(0, '127.0.0.1', resolve)));
    afterAll(() => {
      source.closeAllConnections();
      source.close();
    });
    beforeEach(() => {
      filter = jest.spyOn(AllExceptionsFilter.prototype, 'catch');
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    });
    // 斷線之後後端照常服務，也沒有錯誤跑到「標頭已經送出」的錯誤處理
    afterEach(async () => {
      expect(filter).not.toHaveBeenCalled();
      jest.restoreAllMocks();
      expect((await app.call(null, 'GET', addFile('after')))?.status).toBe(200);
    });

    it('客戶端下載到一半關掉：物件儲存的串流跟著關，不當成錯誤記下來', async () => {
      const object = await openObject();
      jest.spyOn(app.storage, 'get').mockResolvedValue(object);
      const req = open(addFile('abort'));
      req.on('error', () => undefined);
      await new Promise<void>((resolve) => req.on('response', (res) => res.once('data', () => resolve())));
      expect(object.stream.destroyed).toBe(false);
      req.destroy();
      expect(await until(() => object.stream.closed)).toBe(true);
      await wait(50);
      expect(warn).not.toHaveBeenCalled();
    });

    it('客戶端在等物件儲存回應時就關掉：拿到的串流也要關，不當成錯誤記下來', async () => {
      const object = await openObject();
      let answer!: () => void;
      const asked = new Promise<void>((asked) => {
        jest.spyOn(app.storage, 'get').mockImplementation(() => {
          asked();
          return new Promise((resolve) => (answer = () => resolve(object)));
        });
      });
      const req = open(addFile('abort-early'));
      req.on('error', () => undefined);
      await asked;
      req.destroy();
      await wait(50);
      answer();
      expect(await until(() => object.stream.closed)).toBe(true);
      await wait(50);
      expect(warn).not.toHaveBeenCalled();
    });

    it('物件儲存傳到一半壞掉：客戶端看得出沒傳完，不會拿到「成功」的半個檔；後端記一筆', async () => {
      jest.spyOn(app.storage, 'get').mockResolvedValue(await openObject());
      const req = open(addFile('broken'));
      const outcome = new Promise<string>((resolve) => {
        req.on('error', () => resolve('error'));
        req.on('response', (res) => {
          res.once('data', () => source.closeAllConnections());
          res.on('error', () => resolve('error'));
          res.on('end', () => resolve('end'));
        });
      });
      expect(await outcome).toBe('error');
      expect(await until(() => warn.mock.calls.length > 0)).toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });
});
