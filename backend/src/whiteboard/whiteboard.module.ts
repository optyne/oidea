import { Module } from '@nestjs/common';
import { WhiteboardController } from './whiteboard.controller';
import { WhiteboardService } from './whiteboard.service';
import { WhiteboardGateway } from './whiteboard.gateway';
import { WhiteboardAssetsController, WhiteboardThumbnailController } from './whiteboard-assets.controller';
import { WhiteboardAssetsService } from './whiteboard-assets.service';
import { WhiteboardPagesController } from './whiteboard-pages.controller';
import { WhiteboardPagesService } from './whiteboard-pages.service';
import { MessagePresenter } from '../messages/message-presenter';
import { StorageModule } from '../storage/storage.module';

@Module({
  imports: [StorageModule],
  controllers: [
    WhiteboardController,
    WhiteboardPagesController,
    WhiteboardAssetsController,
    WhiteboardThumbnailController,
  ],
  // MessagePresenter 只依賴 FilePresenter：白板改名時要重送聊天裡的白板卡片
  providers: [WhiteboardService, WhiteboardPagesService, WhiteboardAssetsService, WhiteboardGateway, MessagePresenter],
  exports: [WhiteboardService],
})
export class WhiteboardModule {}
