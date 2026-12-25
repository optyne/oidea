import { Module } from '@nestjs/common';
import { ChannelAccessModule } from '../channels/channel-access.module';
import { FilesModule } from '../files/files.module';
import { KnowledgeModule } from '../knowledge/knowledge.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [ChannelAccessModule, FilesModule, KnowledgeModule],
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
