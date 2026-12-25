import { Module } from '@nestjs/common';
import { ChannelAccessService } from './channel-access.service';

/** 獨立成一個只依賴 Prisma 的模組，頻道、訊息、檔案、搜尋都能匯入而不會互相繞圈。 */
@Module({
  providers: [ChannelAccessService],
  exports: [ChannelAccessService],
})
export class ChannelAccessModule {}
