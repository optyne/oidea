import { INestApplication, Type, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { AuditModule } from '../../audit/audit.module';
import { AuthModule } from '../../auth/auth.module';
import { FakeRedis } from '../../auth/testing/auth-fakes';
import { ChannelsModule } from '../../channels/channels.module';
import { AllExceptionsFilter } from '../../common/http-exception.filter';
import { PrismaModule } from '../../common/prisma.module';
import { PrismaService } from '../../common/prisma.service';
import { RedisModule } from '../../common/redis.module';
import { RedisService } from '../../common/redis.service';
import { CompanyModule } from '../../company/company.module';
import { MessagesModule } from '../../messages/messages.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { StorageService } from '../../storage/storage.service';
import { WorkspacesModule } from '../../workspaces/workspaces.module';
import { RealtimeModule } from '../realtime.module';
import { ChatSocket } from './chat-socket';

export interface ApiResult {
  status: number;
  body: any;
}

/**
 * 聊天的端到端測試組裝（只給 *.pg.spec.ts）：真的 Postgres、真的 HTTP、真的 socket.io。
 * 只把 Redis 換成記憶體版、物件儲存換成「記下刪了什麼」；不載入整個 AppModule，避開排程與限流。
 */
export class ChatHarness {
  /** 從物件儲存刪掉的路徑。 */
  readonly removedObjects: string[] = [];

  private app: INestApplication;
  private readonly sockets: ChatSocket[] = [];

  constructor(
    private readonly prisma: PrismaClient,
    private readonly extraModules: Type<unknown>[] = [],
  ) {}

  async start(): Promise<void> {
    process.env.JWT_SECRET = 'test-secret';
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        PrismaModule,
        RedisModule,
        AuditModule,
        CompanyModule,
        AuthModule,
        RealtimeModule,
        WorkspacesModule,
        ChannelsModule,
        MessagesModule,
        NotificationsModule,
        ...this.extraModules,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(this.prisma)
      .overrideProvider(RedisService)
      .useValue(new FakeRedis())
      .overrideProvider(StorageService)
      .useValue({ remove: async (key: string) => void this.removedObjects.push(key) })
      .compile();
    this.app = moduleRef.createNestApplication({ logger: false });
    // 跟 main.ts 相同的設定
    this.app.setGlobalPrefix('api');
    this.app.useGlobalFilters(new AllExceptionsFilter());
    this.app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await this.app.listen(0, '127.0.0.1');
  }

  async stop(): Promise<void> {
    await this.disconnectAll();
    await this.app.close();
  }

  get<T>(token: Type<T> | (abstract new (...args: any[]) => T)): T {
    return this.app.get(token, { strict: false });
  }

  // ─────────── 接口 ───────────

  /** 以某個人的身分呼叫接口，例如 `call(ann, 'GET /channels/…')`；路徑不含 `/api`。 */
  call(userId: string, route: string, body?: unknown): Promise<ApiResult> {
    return this.callWith(this.tokenOf(userId), route, body);
  }

  async callWith(token: string, route: string, body?: unknown): Promise<ApiResult> {
    const [method, path] = route.split(' ');
    const res = await fetch(`http://127.0.0.1:${this.port}/api${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  }

  /** 同 `call`，但一定要成功；直接回傳內容。 */
  async ok(userId: string, route: string, body?: unknown): Promise<any> {
    const res = await this.call(userId, route, body);
    if (res.status >= 300) throw new Error(`${route} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }

  /** 發一則訊息，回傳 `MessageDto`。 */
  send(userId: string, channelId: string, content: string, extra: Record<string, unknown> = {}): Promise<any> {
    return this.ok(userId, 'POST /messages', { channelId, content, ...extra });
  }

  // ─────────── 即時連線 ───────────

  /** 連上，並等伺服器送 `ready`。 */
  async connect(userId: string): Promise<ChatSocket> {
    const socket = this.open(userId);
    await socket.accepted;
    await socket.waitFor('ready');
    return socket;
  }

  /** 開始連線，不等結果。 */
  open(userId: string): ChatSocket {
    const socket = new ChatSocket(this.port, this.tokenOf(userId));
    this.sockets.push(socket);
    return socket;
  }

  /** 關掉到目前為止開的全部連線。 */
  async disconnectAll(): Promise<void> {
    await Promise.all(this.sockets.splice(0).map((s) => s.close()));
  }

  private tokenOf(userId: string): string {
    return this.get(JwtService).sign({ sub: userId, email: `${userId}@pg.test`, typ: 'access', tv: 0 });
  }

  private get port(): number {
    return this.app.getHttpServer().address().port;
  }
}
