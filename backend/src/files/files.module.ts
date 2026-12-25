import { Module } from '@nestjs/common';
import { ChannelAccessModule } from '../channels/channel-access.module';
import { StorageModule } from '../storage/storage.module';
import { FileContentController } from './file-content.controller';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';

@Module({
  imports: [ChannelAccessModule, StorageModule],
  controllers: [FilesController, FileContentController],
  providers: [FilesService],
  exports: [FilesService],
})
export class FilesModule {}
