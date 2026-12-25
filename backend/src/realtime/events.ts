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
  /** 被移出工作空間或離職：這個工作空間的東西都不能再看，畫面要整個收掉。 */
  workspaceRemoved: { workspaceId: string };
  notification: { notification: Notification; unreadCount: number };
  /** 通知不是因為新通知而變動（別的分頁標成已讀、訊息刪除連帶刪掉通知）：鈴鐺數字照這個改。 */
  notificationsChanged: { unreadCount: number };
}

export interface ChannelRemoved {
  channelId: string;
  reason: 'left' | 'removed' | 'deleted';
}
