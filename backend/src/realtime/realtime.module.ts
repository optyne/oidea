import { Global, Module } from '@nestjs/common';
import { PresenceService } from './presence.service';
import { RealtimeService } from './realtime.service';

/** 設為 Global：頻道、訊息、通知、工作空間都要送事件。只依賴 Prisma 與全域 AuthModule 的 SocketRegistry。 */
@Global()
@Module({
  providers: [PresenceService, RealtimeService],
  exports: [PresenceService, RealtimeService],
})
export class RealtimeModule {}
