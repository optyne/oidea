import { FakeClock } from '../common/clock';
import { FilePresenter } from './file-presenter';
import { UrlSigner } from './url-signer';

const config = (secret?: string) => ({ get: () => secret }) as any;
const HOUR = 3600_000;

describe('UrlSigner', () => {
  const start = Date.UTC(2026, 11, 25, 3, 0, 0);
  const parse = (url: string) => {
    const [path, query] = url.split('?');
    const p = new URLSearchParams(query);
    return { path, exp: p.get('exp'), sig: p.get('sig'), params: p };
  };

  it('自己簽的驗得過；換路徑、改期限、改簽章、少參數都不行', () => {
    const signer = new UrlSigner(config('s1'), new FakeClock(start));
    const { path, exp, sig } = parse(signer.sign('/files/a/content'));
    expect(signer.verify(path, exp, sig)).toBe(true);
    expect(signer.verify('/files/b/content', exp, sig)).toBe(false);
    expect(signer.verify(path, String(Number(exp) + 3600), sig)).toBe(false);
    expect(signer.verify(path, exp, `${sig!.slice(0, -1)}${sig!.endsWith('A') ? 'B' : 'A'}`)).toBe(false);
    for (const [e, s] of [[undefined, sig], [exp, undefined], [[exp], sig], [exp, [sig]], ['', ''], ['-1', sig], ['1e9', sig]]) {
      expect(signer.verify(path, e, s)).toBe(false);
    }
  });

  it('至少撐 6 小時、最多 12 小時', () => {
    const clock = new FakeClock(start);
    const signer = new UrlSigner(config('s1'), clock);
    for (const offset of [0, 1, 3 * HOUR, 6 * HOUR - 1000]) {
      clock.set(start + offset);
      const { path, exp, sig } = parse(signer.sign('/x'));
      clock.set(start + offset + 6 * HOUR - 1000);
      expect(signer.verify(path, exp, sig)).toBe(true);
      clock.set(start + offset + 12 * HOUR);
      expect(signer.verify(path, exp, sig)).toBe(false);
    }
  });

  it('同一段時間內簽出來的網址一樣（瀏覽器快取得到）', () => {
    const clock = new FakeClock(start);
    const signer = new UrlSigner(config('s1'), clock);
    const first = signer.sign('/x');
    clock.advance(2 * HOUR);
    expect(signer.sign('/x')).toBe(first);
  });

  it('換掉 JWT_SECRET 舊網址就失效；沒設 JWT_SECRET 直接不啟動', () => {
    const clock = new FakeClock(start);
    const { path, exp, sig } = parse(new UrlSigner(config('s1'), clock).sign('/x'));
    expect(new UrlSigner(config('s2'), clock).verify(path, exp, sig)).toBe(false);
    expect(() => new UrlSigner(config(undefined), clock)).toThrow('JWT_SECRET');
  });

  it('FilePresenter 不外流內部欄位', () => {
    const signer = new UrlSigner(config('s1'), new FakeClock(start));
    const row = {
      id: 'f1', workspaceId: 'w', uploaderId: 'u', messageId: null, taskId: null, channelId: 'c',
      fileName: '報價單.pdf', fileType: 'application/pdf', fileSize: 3, folderPath: null, createdAt: new Date(start),
      url: 'minio:9000/bucket/secret-key', objectKey: 'secret-key', internal: false, thumbnailUrl: null, deletedAt: null,
    };
    const dto = new FilePresenter(signer).toDto(row);
    expect(Object.keys(dto).sort()).toEqual(
      ['channelId', 'createdAt', 'fileName', 'fileSize', 'fileType', 'folderPath', 'id', 'messageId', 'taskId', 'uploaderId', 'url', 'workspaceId'],
    );
    expect(dto.url).toMatch(/^\/files\/f1\/content\?exp=\d+&sig=[\w-]{43}$/);
  });
});
