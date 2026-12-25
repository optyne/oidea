import { Module } from '@nestjs/common';
import { WhiteboardController } from './whiteboard.controller';
import { WhiteboardService } from './whiteboard.service';
import { WhiteboardGateway } from './whiteboard.gateway';
import { WhiteboardAssetsController, WhiteboardThumbnailController } from './whiteboard-assets.controller';
import { WhiteboardAssetsService } from './whiteboard-assets.service';
import { WhiteboardPagesController } from './whiteboard-pages.controller';
import { WhiteboardPagesService } from './whiteboard-pages.service';
import { StorageModule } from '../storage/storage.module';

@Module({
  imports: [StorageModule],
  controllers: [
    WhiteboardController,
    WhiteboardPagesController,
    WhiteboardAssetsController,
    WhiteboardThumbnailController,
  ],
  providers: [WhiteboardService, WhiteboardPagesService, WhiteboardAssetsService, WhiteboardGateway],
  exports: [WhiteboardService],
})
export class WhiteboardModule {}
