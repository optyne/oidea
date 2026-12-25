import type { AddressInfo } from 'net';
import { Controller, ForbiddenException, Get, UnauthorizedException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { getOptionsToken, ThrottlerModule } from '@nestjs/throttler';
import { AppModule } from '../app.module';
import { AuthController } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { FileContentController } from '../files/file-content.controller';
import { StorageService } from '../storage/storage.service';
import { UrlSigner } from '../storage/url-signer';
import { WhiteboardThumbnailController } from '../whiteboard/whiteboard-assets.controller';
import { WhiteboardAssetsService } from '../whiteboard/whiteboard-assets.service';
import { Clock } from './clock';
import { PrismaService } from './prisma.service';
import { throttleOptions, UserThrottlerGuard } from './user-throttler.guard';

@Controller()
class PingController {
  @Get('ping')
  ping() {
    return 'ok';
  }
}

/**
 * 真的 HTTP、真的守衛與計數；只有時鐘是假的（停住，由測試往前撥），機器再慢也不會跨過「一秒」的界線。
 * 不同來源 IP 用 X-Forwarded-For 模擬，跟正式環境在反向代理後面一樣。
 */
describe('速率限制：登入的人各算各的，其他按 IP', () => {
  jest.setTimeout(30_000); // 有的測試要真的送出幾百個請求，機器忙的時候會超過預設的 5 秒
  let app: NestExpressApplication;
  let base: string;
  const jwt = new JwtService({ secret: 'test-secret' });
  const claims = (sub: string) => ({ sub, email: `${sub}@example.com`, typ: 'access', tv: 0 });
  const tokenOf = (sub: string) => jwt.sign(claims(sub), { expiresIn: '15m' });

  interface Who {
    ip?: string;
    token?: string;
  }
  const request = (path: string, { ip = '10.0.0.1', token }: Who, init: RequestInit = {}) =>
    fetch(base + path, {
      ...init,
      headers: {
        'x-forwarded-for': ip,
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        ...(init.headers as Record<string, string>),
      },
    });
  /** 同時送出 `times` 個請求，回傳被擋下（429）的個數。 */
  const blocked = async (times: number, who: Who, path = '/ping') => {
    const statuses = await Promise.all(
      Array.from({ length: times }, async () => {
        const res = await request(path, who);
        await res.arrayBuffer();
        return res.status;
      }),
    );
    return statuses.filter((status) => status === 429).length;
  };

  beforeEach(async () => {
    jest.useFakeTimers({
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
      ],
    });
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({ JWT_SECRET: 'test-secret' })] }),
        ThrottlerModule.forRoot(throttleOptions()),
      ],
      controllers: [PingController, AuthController, FileContentController, WhiteboardThumbnailController],
      providers: [
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
        {
          provide: AuthService,
          useValue: {
            login: async () => {
              throw new UnauthorizedException('信箱或密碼錯誤');
            },
          },
        },
        { provide: UrlSigner, useValue: { verify: () => false } },
        { provide: PrismaService, useValue: {} },
        { provide: StorageService, useValue: {} },
        { provide: Clock, useValue: {} },
        {
          provide: WhiteboardAssetsService,
          useValue: {
            openThumbnail: async () => {
              throw new ForbiddenException('簽章無效');
            },
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    app.set('trust proxy', 1);
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await app.close();
    jest.useRealTimers();
  });

  it('同一個 IP 的兩個人各有各的額度：每秒 30 次', async () => {
    const amy = { token: tokenOf('amy') };
    const bob = { token: tokenOf('bob') };
    expect(await Promise.all([blocked(30, amy), blocked(30, bob)])).toEqual([0, 0]);
    expect(await blocked(3, amy)).toBe(3);
    expect(await blocked(1, bob)).toBe(1);
    // 兩個人都用完了，同一間辦公室的第三個人與還沒登入的人不受影響
    expect(await blocked(30, { token: tokenOf('carl') })).toBe(0);
    expect(await blocked(20, {})).toBe(0);
    jest.advanceTimersByTime(1000);
    expect(await blocked(30, amy)).toBe(0);
  });

  it('每分鐘 600 次', async () => {
    const amy = { token: tokenOf('amy') };
    for (let second = 0; second < 20; second++) {
      expect(await blocked(30, amy)).toBe(0);
      jest.advanceTimersByTime(1000);
    }
    expect(await blocked(1, amy)).toBe(1);
    expect(await blocked(1, { token: tokenOf('bob') })).toBe(0);
    jest.advanceTimersByTime(60_000);
    expect(await blocked(1, amy)).toBe(0);
  });

  it('同一個人換 IP、換一張新的 token，仍算同一份', async () => {
    expect(await blocked(10, { token: tokenOf('amy'), ip: '10.0.0.1' })).toBe(0);
    expect(await blocked(10, { token: tokenOf('amy'), ip: '10.0.0.2' })).toBe(0);
    const renewed = jwt.sign(claims('amy'), { expiresIn: '10m' });
    expect(await blocked(10, { token: renewed, ip: '10.0.0.3' })).toBe(0);
    expect(await blocked(1, { token: renewed, ip: '10.0.0.4' })).toBe(1);
  });

  it('沒登入：按 IP 算，每秒 20 次、每分鐘 120 次', async () => {
    for (let second = 0; second < 6; second++) {
      expect(await blocked(20, {})).toBe(0);
      if (second === 0) expect(await blocked(1, { ip: '10.0.0.2' })).toBe(0);
      jest.advanceTimersByTime(1000);
    }
    expect(await blocked(1, {})).toBe(1);
    expect(await blocked(1, { ip: '10.0.0.2' })).toBe(0);
  });

  it('單秒超過 20 次就擋', async () => {
    expect(await blocked(20, {})).toBe(0);
    expect(await blocked(1, {})).toBe(1);
  });

  it('偽造、過期、不是登入用的 token 都躲不掉 IP 限流，每次換一張也一樣', async () => {
    const forge = (sub: string) => new JwtService({ secret: 'guess' }).sign(claims(sub), { expiresIn: '15m' });
    const unsigned = [{ alg: 'none', typ: 'JWT' }, claims('amy')]
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
      .join('.');
    const real = tokenOf('amy');
    const fakes = [
      ...Array.from({ length: 10 }, (_, i) => forge(`user-${i}`)),
      jwt.sign(claims('amy'), { expiresIn: -1 }),
      jwt.sign({ sub: 'amy', email: 'a@example.com' }, { expiresIn: '15m' }),
      jwt.sign({ ...claims('amy'), typ: 'refresh' }, { expiresIn: '15m' }),
      jwt.sign({ ...claims('amy'), sub: '' }, { expiresIn: '15m' }),
      `${unsigned}.`,
      `${real.slice(0, -4)}AAAA`,
      'bot_1234567890',
      'garbage',
      '',
      'a.b.c',
    ];
    expect(fakes).toHaveLength(20);
    for (const token of fakes) expect([token, await blocked(1, { token })]).toEqual([token, 0]);
    // 同一個 IP 的 20 次用完了：再換一張偽造的、或乾脆不帶，都被擋
    expect(await blocked(1, { token: forge('another') })).toBe(1);
    expect(await blocked(1, {})).toBe(1);
    // 真的登入的人不受影響
    expect(await blocked(1, { token: real })).toBe(0);
  });

  it('登入接口維持每個 IP 每分鐘 5 次：帶不同人的有效 token 也不會多出額度', async () => {
    const login = async (who: Who) => {
      const res = await request('/auth/login', who, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'victim@example.com', password: 'guess' }),
      });
      await res.arrayBuffer();
      return res.status;
    };
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push(await login({ token: tokenOf(`user-${i}`) }));
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await login({})).toBe(429);
    expect(await login({ ip: '10.0.0.2' })).toBe(401);
  });

  it('檔案內容不計次：一次打開很多圖片的頻道不會被擋', async () => {
    expect(await blocked(200, {}, '/files/f-1/content')).toBe(0);
  });

  it('白板縮圖也不計次：一次列出很多頁的白板不會被擋，也不會吃掉其他接口的額度', async () => {
    const statuses = await Promise.all(
      Array.from({ length: 200 }, async () => {
        const res = await request('/whiteboard/b-1/pages/p-1/thumbnail?exp=1&sig=x', {});
        await res.arrayBuffer();
        return res.status;
      }),
    );
    // 每一個都走到接口本身（簽章不對 → 403），沒有一個是 429
    expect([...new Set(statuses)]).toEqual([403]);
    expect(await blocked(20, {})).toBe(0);
  });

  it('一個人被擋過又恢復，不會讓別人的次數停在原地', async () => {
    const amy = { token: tokenOf('amy') };
    const bob = { token: tokenOf('bob') };
    expect(await blocked(31, amy)).toBe(1);
    jest.advanceTimersByTime(900);
    expect(await blocked(25, bob)).toBe(0);
    jest.advanceTimersByTime(200);
    expect(await blocked(1, amy)).toBe(0); // amy 恢復
    jest.advanceTimersByTime(5000);
    expect(await blocked(30, bob)).toBe(0); // 五秒後 bob 之前的 25 次早就過期
  });

  it('AppModule 用的就是這個守衛與這組額度', () => {
    expect(Reflect.getMetadata('providers', AppModule)).toContainEqual({ provide: APP_GUARD, useClass: UserThrottlerGuard });
    const throttler = Reflect.getMetadata('imports', AppModule).find((m: any) => m.module === ThrottlerModule);
    const options = throttler.providers.find((p: any) => p.provide === getOptionsToken()).useValue;
    expect(options.throttlers).toEqual(throttleOptions().throttlers);
    expect(options.storage.constructor).toBe(throttleOptions().storage.constructor);
  });
});
