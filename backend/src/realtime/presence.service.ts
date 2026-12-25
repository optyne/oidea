import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { SocketRegistry } from '../auth/socket-registry';

/**
 * 最後一條連線斷掉後，過這麼久都沒有新連線才算離線。
 * access token 每 15 分鐘到期，前端會換一條新連線；沒有這段時間，每個人每 15 分鐘就會閃一次離線。
 */
export const OFFLINE_GRACE_MS = 10_000;

/** 誰在線上。第一條連線建立就算上線；離線延後 `OFFLINE_GRACE_MS` 才成立。 */
@Injectable()
export class PresenceService implements OnModuleDestroy {
  /** 剛斷線、還在寬限期內的人。 */
  private readonly leaving = new Map<string, NodeJS.Timeout>();
  private offlineListener: (userId: string) => void = () => undefined;

  constructor(private readonly registry: SocketRegistry) {
    registry.onTransition((userId, connected) => {
      this.cancel(userId);
      if (connected) return;
      const timer = setTimeout(() => {
        this.leaving.delete(userId);
        this.offlineListener(userId);
      }, OFFLINE_GRACE_MS);
      timer.unref();
      this.leaving.set(userId, timer);
    });
  }

  isOnline(userId: string): boolean {
    return this.registry.count(userId) > 0 || this.leaving.has(userId);
  }

  /** 寬限期過了、確定離線時呼叫。 */
  onOffline(listener: (userId: string) => void): void {
    this.offlineListener = listener;
  }

  onModuleDestroy(): void {
    for (const userId of [...this.leaving.keys()]) this.cancel(userId);
  }

  private cancel(userId: string): void {
    clearTimeout(this.leaving.get(userId));
    this.leaving.delete(userId);
  }
}
