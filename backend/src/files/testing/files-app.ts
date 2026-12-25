import { Readable } from 'stream';
import { ExecutionContext, Module, ModuleMetadata, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { Clock, FakeClock } from '../../common/clock';
import { AllExceptionsFilter } from '../../common/http-exception.filter';
import { PrismaService } from '../../common/prisma.service';
import { StorageService, StoredObject } from '../../storage/storage.service';

/** 測試用的檔案大小上限：FILE_MAX_SIZE_MB=0.001 → 1048 個位元組。 */
export const TEST_MAX_BYTES = 1048;

/** 記憶體版的物件儲存，介面與 StorageService 相同（真的 MinIO 協定另外用腳本驗）。 */
export class MemoryStorage {
  readonly bucket = 'test-bucket';
  readonly objects = new Map<string, Buffer>();
  /** 每次讀取給出去的串流，用來確認沒有漏關。 */
  readonly opened: Readable[] = [];

  async put(key: string, body: Buffer): Promise<void> {
    this.objects.set(key, body);
  }

  async get(key: string, range?: { start: number; length: number }): Promise<StoredObject | null> {
    const body = this.objects.get(key);
    if (!body) return null;
    const stream = Readable.from([range ? body.subarray(range.start, range.start + range.length) : body]);
    this.opened.push(stream);
    return { stream, size: body.length, contentType: 'application/octet-stream' };
  }

  async remove(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

@Module({})
class TestInfraModule {}

export interface Reply {
  status: number;
  headers: Headers;
  /** JSON 內容；不是 JSON 時是 undefined。 */
  body: any;
  bytes: Buffer;
}

export type FilesApp = Awaited<ReturnType<typeof startFilesApp>>;

/**
 * 起一個只含指定模組的 HTTP 伺服器，管線（前綴、驗證、錯誤格式）與 main.ts 相同。
 * 登入驗證換成「標頭 x-test-user 是誰就是誰」，沒帶就 401；其餘都是真的程式。
 */
export async function startFilesApp(prisma: unknown, imports: NonNullable<ModuleMetadata['imports']>) {
  const storage = new MemoryStorage();
  const clock = new FakeClock(Date.now());
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [() => ({ JWT_SECRET: 'test-secret', FILE_MAX_SIZE_MB: '0.001' })],
      }),
      {
        module: TestInfraModule,
        global: true,
        providers: [
          { provide: PrismaService, useValue: prisma },
          { provide: Clock, useValue: clock },
        ],
        exports: [PrismaService, Clock],
      },
      ...imports,
    ],
  })
    .overrideProvider(StorageService)
    .useValue(storage)
    .overrideGuard(JwtAuthGuard)
    .useValue({
      canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest();
        const userId = req.headers['x-test-user'];
        if (!userId) throw new UnauthorizedException();
        req.user = { userId };
        return true;
      },
    })
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.listen(0, '127.0.0.1');
  const port: number = app.getHttpServer().address().port;
  const base = `http://127.0.0.1:${port}/api`;

  /** `as` 是 null 表示沒登入。`path` 相對於 `/api`，所以 FileDto 的 `url` 可以直接傳進來。 */
  const call = async (as: string | null, method: string, path: string, init: RequestInit = {}): Promise<Reply> => {
    const res = await fetch(base + path, {
      method,
      ...init,
      headers: { ...(as ? { 'x-test-user': as } : {}), ...(init.headers as Record<string, string>) },
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    const isJson = res.headers.get('content-type')?.startsWith('application/json') && bytes.length > 0;
    return { status: res.status, headers: res.headers, bytes, body: isJson ? JSON.parse(bytes.toString('utf8')) : undefined };
  };

  /**
   * 上傳。multipart 自己組，才能指定檔名的原始寫法（預設與瀏覽器、Dio 相同：`filename="…"` 直接放 UTF-8）
   * 與亂寫的內容型別。
   */
  const upload = (
    as: string | null,
    query: Record<string, string>,
    file: { name?: string; disposition?: string; type?: string | null; body?: Buffer | string },
  ): Promise<Reply> => {
    const boundary = 'x-test-boundary';
    const type = file.type === undefined ? 'application/octet-stream' : file.type;
    const head =
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; ${file.disposition ?? `filename="${file.name}"`}\r\n` +
      `${type === null ? '' : `Content-Type: ${type}\r\n`}\r\n`;
    return call(as, 'POST', `/files/upload?${new URLSearchParams(query)}`, {
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: Buffer.concat([Buffer.from(head), Buffer.from(file.body ?? 'x'), Buffer.from(`\r\n--${boundary}--\r\n`)]),
    });
  };

  return { app, port, storage, clock, call, upload, close: () => app.close() };
}

/** 從 `Content-Disposition` 拿檔名，跟瀏覽器一樣以 `filename*` 為準。 */
export function fileNameOf(headers: Headers): string {
  return decodeURIComponent(/filename\*=UTF-8''([^;]*)/.exec(headers.get('content-disposition') ?? '')?.[1] ?? '');
}
