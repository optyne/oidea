import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { userBriefSelect } from '../channels/channel.types';
import { FilePresenter } from '../storage/file-presenter';
import { MessageDto, MessageType } from './message.types';

export const reactionSelect = {
  id: true,
  messageId: true,
  userId: true,
  emoji: true,
  createdAt: true,
} satisfies Prisma.MessageReactionSelect;

/** 先按的在前。 */
export const reactionOrder = [
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.MessageReactionOrderByWithRelationInput[];

/** 組出 `MessageDto` 要查的欄位。 */
export const messageSelect = {
  id: true,
  channelId: true,
  senderId: true,
  parentId: true,
  broadcastId: true,
  clientId: true,
  type: true,
  content: true,
  metadata: true,
  editedAt: true,
  createdAt: true,
  deletedAt: true,
  sender: { select: userBriefSelect },
  reactions: { select: reactionSelect, orderBy: reactionOrder },
  files: {
    where: { deletedAt: null },
    select: {
      id: true,
      workspaceId: true,
      uploaderId: true,
      messageId: true,
      taskId: true,
      channelId: true,
      fileName: true,
      fileType: true,
      fileSize: true,
      folderPath: true,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
  pinnedIn: { select: { id: true }, take: 1 },
  _count: { select: { replies: { where: { deletedAt: null } } } },
} satisfies Prisma.MessageSelect;

export type MessageRow = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;

/**
 * 訊息列 → `MessageDto`，訊息格式的唯一出處：REST、即時事件、廣播、排程、bot、AI 都經過這裡。
 * 已刪除的訊息（空殼）在這裡清掉內容，不靠每個呼叫者記得。
 */
@Injectable()
export class MessagePresenter {
  constructor(private readonly files: FilePresenter) {}

  toDto({ pinnedIn, files, ...row }: MessageRow): MessageDto {
    const message = { ...row, type: row.type as MessageType };
    if (row.deletedAt) return { ...message, content: null, metadata: null, reactions: [], files: [], pinned: false };
    return {
      ...message,
      metadata: row.metadata as MessageDto['metadata'],
      files: files.map((file) => this.files.toDto(file)),
      pinned: pinnedIn.length > 0,
    };
  }
}
