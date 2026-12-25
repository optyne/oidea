import { Module } from '@nestjs/common';
import { ChannelAccessModule } from '../channels/channel-access.module';
import { MessagePresenter } from '../messages/message-presenter';
import { StorageModule } from '../storage/storage.module';
import { FileContentController } from './file-content.controller';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { UnsentUploadsSweeper } from './unsent-uploads.sweeper';

@Module({
  imports: [ChannelAccessModule, StorageModule],
  controllers: [FilesController, FileContentController],
  // MessagePresenter 只依賴 FilePresenter；直接在這裡提供，不必為了它匯入整個訊息模組
  providers: [FilesService, MessagePresenter, UnsentUploadsSweeper],
  exports: [FilesService],
})
export class FilesModule {}
