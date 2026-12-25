import { Module } from '@nestjs/common';
import { ChannelAccessModule } from './channel-access.module';
import { ChannelDepartureService } from './channel-departure.service';
import { ChannelSummaryService } from './channel-summary.service';
import { ChannelsController } from './channels.controller';
import { ChannelsService } from './channels.service';
import { DefaultChannelService } from './default-channel.service';
import { ReadStateService } from './read-state.service';

@Module({
  imports: [ChannelAccessModule],
  controllers: [ChannelsController],
  providers: [ChannelsService, ChannelSummaryService, ChannelDepartureService, DefaultChannelService, ReadStateService],
  exports: [ChannelSummaryService, ChannelDepartureService, DefaultChannelService, ReadStateService],
})
export class ChannelsModule {}
