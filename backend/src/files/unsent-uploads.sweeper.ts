import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { FilesService } from './files.service';

/** 每小時收一次沒送出的聊天附件（見 `FilesService.sweepUnsentUploads`）。 */
@Injectable()
export class UnsentUploadsSweeper {
  private readonly logger = new Logger(UnsentUploadsSweeper.name);

  constructor(private readonly files: FilesService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async tick(): Promise<void> {
    try {
      const swept = await this.files.sweepUnsentUploads(new Date());
      if (swept > 0) this.logger.log(`收掉 ${swept} 個沒送出的聊天附件`);
    } catch (err) {
      this.logger.error(`清理沒送出的附件失敗：${(err as Error).message}`);
    }
  }
}
