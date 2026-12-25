import { Prisma } from '@prisma/client';

/** 回給客戶端的頻道資料格式（規格 §4）。 */

export const userBriefSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;

export type UserBrief = Prisma.UserGetPayload<{ select: typeof userBriefSelect }>;
export type UserPresence = UserBrief & { online: boolean };

export type ChannelRole = 'admin' | 'member';

export interface ChannelSummary {
  id: string;
  workspaceId: string;
  name: string;
  type: 'public' | 'private' | 'dm';
  description: string | null;
  topic: string | null;
  icon: string | null;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** 公開、私人 = name；私訊 = 其他人的顯示名稱用「、」連起來。 */
  displayName: string;
  /** 私訊才有：自己以外的人。 */
  dmUsers: UserPresence[] | null;
  isMember: boolean;
  myRole: ChannelRole | null;
  canManage: boolean;
  memberCount: number;
  lastReadAt: Date | null;
  lastMessageAt: Date | null;
  unreadCount: number;
  mentionCount: number;
  /** 舊前端用，等於 memberCount。 */
  _count: { members: number };
}

export interface ChannelMemberView {
  userId: string;
  role: ChannelRole;
  joinedAt: Date;
  user: UserPresence;
}

export type ChannelDetail = ChannelSummary & { members: ChannelMemberView[] };

/** 一個人在一個頻道的已讀狀態。 */
export interface ReadState {
  channelId: string;
  lastReadAt: Date | null;
  unreadCount: number;
  mentionCount: number;
}
