import type { UserBrief } from '../channels/channel.types';
import type { FileDto } from '../storage/file-presenter';

/** 回給客戶端的訊息資料格式（規格 §4）。接口與即時事件共用，由 `MessagePresenter` 產生。 */

export type MessageType = 'text' | 'image' | 'file' | 'whiteboard' | 'system';

export interface Reaction {
  id: string;
  messageId: string;
  userId: string;
  emoji: string;
  createdAt: Date;
}

export interface MessageDto {
  id: string;
  channelId: string;
  senderId: string;
  parentId: string | null;
  broadcastId: string | null;
  clientId: string | null;
  type: MessageType;
  content: string | null;
  metadata: Record<string, unknown> | null;
  editedAt: Date | null;
  createdAt: Date;
  /** 有值 = 已刪除、但底下還有回覆而留下的空殼。 */
  deletedAt: Date | null;
  sender: UserBrief;
  reactions: Reaction[];
  /** 還沒刪的附件，依上傳順序。 */
  files: FileDto[];
  pinned: boolean;
  /** 還沒刪的回覆數。 */
  _count: { replies: number };
}

export interface MessageDeleted {
  id: string;
  channelId: string;
  parentId: string | null;
  /** true = 還有回覆，留下空殼；false = 整則消失。 */
  tombstone: boolean;
  /** 刪的是討論串回覆時才有：主訊息剩幾則回覆。 */
  parentReplyCount?: number;
}

export interface MessageReactions {
  messageId: string;
  channelId: string;
  parentId: string | null;
  reactions: Reaction[];
}

export interface MessagePin {
  channelId: string;
  messageId: string;
  pinned: boolean;
}
