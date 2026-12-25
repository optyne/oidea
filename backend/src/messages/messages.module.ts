import { Module } from '@nestjs/common';
import { ChannelAccessModule } from '../channels/channel-access.module';
import { ChannelsModule } from '../channels/channels.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StorageModule } from '../storage/storage.module';
import { MessageNotifier } from './message-notifier.service';
import { MessagePresenter } from './message-presenter';
import { MessageWriterService } from './message-writer.service';
import { MessagesController } from './messages.controller';
import { MessagesGateway } from './messages.gateway';
import { MessagesService } from './messages.service';

@Module({
  imports: [ChannelAccessModule, ChannelsModule, NotificationsModule, StorageModule],
  controllers: [MessagesController],
  providers: [MessagesService, MessageWriterService, MessageNotifier, MessagePresenter, MessagesGateway],
  exports: [MessagesService, MessageWriterService, MessagePresenter, ChannelAccessModule],
})
export class MessagesModule {}
