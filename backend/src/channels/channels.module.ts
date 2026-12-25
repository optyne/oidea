import { Module } from '@nestjs/common';
import { ChannelAccessModule } from './channel-access.module';
import { ChannelSummaryService } from './channel-summary.service';
import { ChannelsController } from './channels.controller';
import { ChannelsService } from './channels.service';
import { DefaultChannelService } from './default-channel.service';
import { ReadStateService } from './read-state.service';

@Module({
  imports: [ChannelAccessModule],
  controllers: [ChannelsController],
  providers: [ChannelsService, ChannelSummaryService, DefaultChannelService, ReadStateService],
  exports: [ChannelSummaryService, DefaultChannelService, ReadStateService],
})
export class ChannelsModule {}
