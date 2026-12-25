import { Readable } from 'stream';
import { Global, Module, OnModuleDestroy, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { json } from 'express';
import { JwtStrategy } from '../../auth/strategies/jwt.strategy';
import { SocketRegistry } from '../../auth/socket-registry';
import { FakeRedis } from '../../auth/testing/auth-fakes';
import { UserStatusService } from '../../auth/user-status.service';
import { WsAuthService } from '../../auth/ws-auth';
import { Clock } from '../../common/clock';
import { AllExceptionsFilter } from '../../common/http-exception.filter';
import { PrismaService } from '../../common/prisma.service';
import { RedisService } from '../../common/redis.service';
import { StorageService, StoredObject } from '../../storage/storage.service';
import { PageRoomsOptions } from '../page-rooms';
import { SceneElement } from '../scene-element';
import { WhiteboardPagesService, WhiteboardRoomsConfig } from '../whiteboard-pages.service';
import { WhiteboardModule } from '../whiteboard.module';
import { TestSocket } from './ws-client';

const SECRET = 'whiteboard-test-secret';

/** 放在記憶體裡的物件儲存（CI 沒有 MinIO）。 */
export class MemoryStorage {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();
  /** 模擬儲存服務連不上。 */
  down = false;

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    if (this.down) throw new ServiceUnavailableException('storage down');
    this.objects.set(key, { body, contentType });
  }

  async get(key: string, range?: { start: number; length: number }): Promise<StoredObject | null> {
    if (this.down) throw new ServiceUnavailableException('storage down');
    const found = this.objects.get(key);
    if (!found) return null;
    const body = range ? found.body.subarray(range.start, range.start + range.length) : found.body;
    return { stream: Readable.from([body]), size: found.body.length, contentType: found.contentType };
  }
}

/** 照真的時間走，但可以往後撥。 */
export class ShiftedClock extends Clock {
  offsetMs = 0;
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
}

export interface ApiResponse {
  status: number;
  body: any;
  headers: Headers;
}

/** 真的 Nest 應用程式（白板模組＋登入驗證）、真的 socket.io、真的 Postgres；只有物件儲存與 Redis 是假的。 */
export async function startWhiteboardApp(prisma: PrismaClient, rooms: PageRoomsOptions = {}) {
  const clock = new ShiftedClock();
  const storage = new MemoryStorage();
  const shared = [
    JwtStrategy,
    UserStatusService,
    WsAuthService,
    SocketRegistry,
    { provide: Clock, useValue: clock },
    { provide: PrismaService, useValue: prisma },
    { provide: RedisService, useValue: new FakeRedis() },
    { provide: WhiteboardRoomsConfig, useValue: rooms },
  ];

  /** 關機時資料庫連線關掉的那一刻要做的檢查。正式環境的 PrismaModule 也是全域模組，之後就寫不進去了。 */
  const lifecycle = { databaseClosing: async (): Promise<void> => undefined };

  @Global()
  @Module({
    imports: [PassportModule, JwtModule.register({ secret: SECRET })],
    providers: shared,
    exports: shared,
  })
  class TestCoreModule implements OnModuleDestroy {
    async onModuleDestroy() {
      await lifecycle.databaseClosing();
    }
  }

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({ JWT_SECRET: SECRET })] }),
      TestCoreModule,
      WhiteboardModule,
    ],
  })
    .overrideProvider(StorageService)
    .useValue(storage)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  // 與 main.ts 相同的設定
  app.use(json({ limit: '20mb' }));
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const origin = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  const jwt = moduleRef.get(JwtService, { strict: false });

  const tokenFor = (userId: string) =>
    jwt.sign({ sub: userId, email: `${userId}@pg.test`, typ: 'access', tv: 0 }, { expiresIn: '20d' });

  /** 呼叫接口；`userId` 給 null 就不帶登入標頭。 */
  const api = async (userId: string | null, method: string, path: string, body?: unknown): Promise<ApiResponse> => {
    const res = await fetch(`${origin}/api${path}`, {
      method,
      headers: {
        ...(userId ? { authorization: `Bearer ${tokenFor(userId)}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const isJson = res.headers.get('content-type')?.includes('json');
    return { status: res.status, body: isJson && text ? JSON.parse(text) : text, headers: res.headers };
  };

  const sockets: TestSocket[] = [];
  const connect = async (userId: string) => {
    const socket = await TestSocket.connect(origin, '/whiteboard', { token: tokenFor(userId) });
    sockets.push(socket);
    return socket;
  };

  return {
    app,
    origin,
    clock,
    storage,
    api,
    connect,
    pages: moduleRef.get(WhiteboardPagesService),
    /** 連上並打開一頁。 */
    openCanvas: async (userId: string, boardId: string, pageId: string) => {
      const canvas = new TestCanvas(await connect(userId), boardId, pageId);
      const ack = await canvas.join();
      if (!ack.ok) throw new Error(`joinPage refused: ${JSON.stringify(ack)}`);
      return canvas;
    },
    closeSockets: () => Promise.all(sockets.splice(0).map((s) => s.close())),
    /** 正常關機；`check` 在資料庫連線要關掉的那一刻執行，看該寫的是不是都寫進去了。 */
    closeAndCheck: async (check: () => Promise<void>) => {
      let result: Promise<void> | undefined;
      lifecycle.databaseClosing = () => {
        result = check();
        // 檢查沒過也要把後端關完，否則連線留著，測試不會結束
        return result.catch(() => undefined);
      };
      await app.close();
      if (!result) throw new Error('shutdown never reached the database module');
      await result;
    },
  };
}

export type WhiteboardApp = Awaited<ReturnType<typeof startWhiteboardApp>>;

/** 測試用的畫布：照 Excalidraw 的規則自己合併收到的元素（刻意不共用後端的比較函式）。 */
export class TestCanvas {
  readonly elements = new Map<string, SceneElement>();

  constructor(
    readonly socket: TestSocket,
    readonly boardId: string,
    readonly pageId: string,
  ) {
    socket.onEvent((event, payload) => {
      if (event === 'pageUpdate' && payload.pageId === pageId) this.receive(payload.elements);
    });
  }

  async join() {
    const ack = await this.socket.emit('joinPage', { boardId: this.boardId, pageId: this.pageId });
    if (ack.ok) this.receive(ack.elements);
    return ack;
  }

  /** 在本機畫（或改）元素並送出。 */
  async draw(...elements: SceneElement[]) {
    this.receive(elements);
    return this.push(elements);
  }

  async push(elements: unknown[]) {
    const ack = await this.socket.emit('pageUpdate', { pageId: this.pageId, elements });
    if (ack.rejected) this.receive(ack.rejected);
    return ack;
  }

  receive(elements: SceneElement[]): void {
    for (const el of elements) {
      const mine = this.elements.get(el.id);
      const wins =
        !mine ||
        el.version > mine.version ||
        (el.version === mine.version && el.versionNonce < mine.versionNonce);
      if (wins) this.elements.set(el.id, el);
    }
  }

  /** 可以直接比較的內容。 */
  get state(): SceneElement[] {
    return sortById([...this.elements.values()]);
  }
}

export const sortById = (elements: SceneElement[]) => [...elements].sort((a, b) => (a.id < b.id ? -1 : 1));

/** 資料庫裡這一頁現在的元素。 */
export async function storedElements(prisma: PrismaClient, pageId: string): Promise<SceneElement[]> {
  const page = await prisma.whiteboardPage.findUniqueOrThrow({ where: { id: pageId } });
  if (!page.drawing) return [];
  return sortById((JSON.parse(Buffer.from(page.drawing).toString('utf8')) as { elements: SceneElement[] }).elements);
}

/** 等到條件成立；逾時就把最後一次的錯誤丟出來。 */
export async function eventually(check: () => unknown, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}
