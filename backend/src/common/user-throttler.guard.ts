import { ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  ThrottlerModuleOptions,
  ThrottlerRequest,
  ThrottlerStorage,
  ThrottlerStorageService,
} from '@nestjs/throttler';
import { THROTTLER_LIMIT } from '@nestjs/throttler/dist/throttler.constants';
import { ExtractJwt } from 'passport-jwt';
import { isAccessPayload } from '../auth/token-types';

/** 登入的人的額度；同一間辦公室共用一個 IP，按 IP 算會互相擠掉。 */
const USER_LIMITS: Record<string, number> = { short: 30, default: 600 };

/**
 * 套件內建的計數器（6.5.0）把「時間到就減一次」的計時器按額度名稱放成一堆：任何一個人被擋住後恢復，
 * 會連別人的計時器一起清掉，別人的次數從此不會減少，正常使用也會被擋。改成每個計數對象各自一堆。
 */
export class SeparateThrottlerStorage extends ThrottlerStorageService {
  increment(key: string, ttl: number, limit: number, blockDuration: number) {
    return super.increment(key, ttl, limit, blockDuration, key);
  }
}

/** 全域額度（沒登入時按 IP 算）。名稱 `short`、`default` 是 `@Throttle`／`@SkipThrottle` 用的，不要改。 */
export const throttleOptions = () => ({
  throttlers: [
    { name: 'short', ttl: 1000, limit: 20 }, // 突發：單秒 20 次
    { name: 'default', ttl: 60_000, limit: 120 }, // 一般：每分鐘 120 次
  ],
  storage: new SeparateThrottlerStorage(),
});

/**
 * 全域速率限制。帶有效 access token 的請求按使用者算（USER_LIMITS），其他按 IP 算。
 *
 * - 這裡只驗 token 的簽章與期限，不查資料庫；帳號停用、登入失效由 JwtAuthGuard 擋。
 *   偽造、過期的 token 當作沒帶，所以換 token 躲不掉 IP 限流。
 * - 路由自己用 `@Throttle` 訂了額度的（登入、註冊、SSO）維持原本的數字、按 IP 算。
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  private readonly jwt: JwtService;
  private readonly bearerToken = ExtractJwt.fromAuthHeaderAsBearerToken();

  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    config: ConfigService,
  ) {
    super(options, storage, reflector);
    this.jwt = new JwtService({ secret: config.getOrThrow<string>('JWT_SECRET') });
  }

  protected async handleRequest(request: ThrottlerRequest): Promise<boolean> {
    const userId = this.hasOwnLimit(request.context) ? null : this.userIdOf(request.context);
    if (!userId) return super.handleRequest(request);
    return super.handleRequest({
      ...request,
      limit: USER_LIMITS[request.throttler.name ?? 'default'] ?? request.limit,
      getTracker: async () => `user:${userId}`,
    });
  }

  private hasOwnLimit(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    return this.throttlers.some(({ name }) => this.reflector.getAllAndOverride(THROTTLER_LIMIT + name, targets) !== undefined);
  }

  private userIdOf(context: ExecutionContext): string | null {
    const token = this.bearerToken(context.switchToHttp().getRequest());
    if (!token) return null;
    try {
      const payload: unknown = this.jwt.verify(token);
      return isAccessPayload(payload) ? payload.sub : null;
    } catch {
      return null;
    }
  }
}
