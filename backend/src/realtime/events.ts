import type { Notification } from '@prisma/client';
import type { ChannelSummary, ReadState } from '../channels/channel.types';
import type { MessageDeleted, MessageDto, MessagePin, MessageReactions } from '../messages/message.types';

/** 房間名稱的唯一出處。 */
export const userRoom = (userId: string): string => `user:${userId}`;
export const workspaceRoom = (workspaceId: string): string => `workspace:${workspaceId}`;
export const channelRoom = (channelId: string): string => `channel:${channelId}`;

/** 送給頻道裡每個人的事件（規格 §5.3）。 */
export interface ChannelEvents {
  newMessage: MessageDto & { parentReplyCount?: number };
  messageUpdated: MessageDto;
  messageDeleted: MessageDeleted;
  reactionUpdated: MessageReactions;
  pinUpdated: MessagePin;
  channelUpdated: {
    id: string;
    name: string;
    description: string | null;
    topic: string | null;
    memberCount: number;
  };
  channelRemoved: ChannelRemoved;
}

/** 只送給本人（全部分頁與裝置）的事件。 */
export interface UserEvents {
  /** 以收件人的角度算出來的摘要。 */
  channelAdded: ChannelSummary;
  channelRemoved: ChannelRemoved;
  channelRead: ReadState;
  notification: { notification: Notification; unreadCount: number };
}

export interface ChannelRemoved {
  channelId: string;
  reason: 'left' | 'removed' | 'deleted';
}
