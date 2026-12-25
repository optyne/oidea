import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { PresenceService } from '../realtime/presence.service';
import { RealtimeService } from '../realtime/realtime.service';
import { ChannelAccessService } from './channel-access.service';
import { Db, activeUserWhere } from './channel-tx';
import {
  ChannelDetail,
  ChannelRole,
  ChannelSummary,
  ReadState,
  UserBrief,
  UserPresence,
  userBriefSelect,
} from './channel.types';

interface ChannelStats {
  channelId: string;
  memberCount: number;
  lastReadAt: Date | null;
  lastMessageAt: Date | null;
  unreadCount: number;
  mentionCount: number;
}

/** 私訊的其他人都離職、連發言紀錄都沒有時顯示的名稱。 */
const NOBODY_LEFT = '已離開的成員';

const byDisplayName = (a: UserBrief, b: UserBrief) =>
  a.displayName.localeCompare(b.displayName, 'zh-Hant') || (a.id < b.id ? -1 : 1);

/**
 * 頻道回給客戶端的樣子，接口與即時事件共用。
 * 只負責計算與通知，不檢查權限：呼叫前要先確認對方看得到這些頻道。
 */
@Injectable()
export class ChannelSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly presence: PresenceService,
    private readonly realtime: RealtimeService,
  ) {}

  /** 從 `userId` 的角度算出這些頻道的摘要，順序同 `channelIds`；不存在或已刪除的略過。 */
  async summarize(userId: string, channelIds: string[]): Promise<ChannelSummary[]> {
    if (channelIds.length === 0) return [];
    const [channels, stats] = await Promise.all([
      this.prisma.channel.findMany({
        where: { id: { in: channelIds }, deletedAt: null },
        include: {
          members: { where: { userId }, select: { role: true, lastReadAt: true } },
          workspace: { select: { members: { where: { userId }, select: { role: true } } } },
        },
      }),
      this.stats(this.prisma, userId, channelIds),
    ]);
    const partners = await this.dmPartners(
      userId,
      channels.filter((c) => c.type === 'dm'),
    );
    const byId = new Map(channels.map((c) => [c.id, c]));
    const statsById = new Map(stats.map((s) => [s.channelId, s]));

    return channelIds.flatMap((id) => {
      const channel = byId.get(id);
      const stat = statsById.get(id);
      if (!channel || !stat) return [];
      const member = channel.members[0] ?? null;
      const dmUsers = partners.get(id) ?? null;
      return {
        id,
        workspaceId: channel.workspaceId,
        name: channel.name,
        type: channel.type as ChannelSummary['type'],
        description: channel.description,
        topic: channel.topic,
        icon: channel.icon,
        isDefault: channel.isDefault,
        createdAt: channel.createdAt,
        updatedAt: channel.updatedAt,
        displayName: dmUsers ? dmUsers.map((u) => u.displayName).join('、') || NOBODY_LEFT : channel.name,
        dmUsers,
        isMember: member !== null,
        myRole: (member?.role as ChannelRole | undefined) ?? null,
        canManage: ChannelAccessService.canManage({
          channel,
          member,
          workspaceRole: channel.workspace.members[0]?.role ?? '',
        }),
        memberCount: stat.memberCount,
        lastReadAt: stat.lastReadAt,
        lastMessageAt: stat.lastMessageAt,
        unreadCount: stat.unreadCount,
        mentionCount: stat.mentionCount,
        _count: { members: stat.memberCount },
      };
    });
  }

  async summary(userId: string, channelId: string): Promise<ChannelSummary> {
    const [summary] = await this.summarize(userId, [channelId]);
    if (!summary) throw new NotFoundException('頻道不存在');
    return summary;
  }

  async detail(userId: string, channelId: string): Promise<ChannelDetail> {
    const summary = await this.summary(userId, channelId);
    const members = await this.prisma.channelMember.findMany({
      where: { channelId, user: activeUserWhere(summary.workspaceId) },
      select: { userId: true, role: true, joinedAt: true, user: { select: userBriefSelect } },
      orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
    });
    return {
      ...summary,
      members: members.map((m) => ({
        userId: m.userId,
        role: m.role as ChannelRole,
        joinedAt: m.joinedAt,
        user: this.withPresence(m.user),
      })),
    };
  }

  async readState(db: Db, userId: string, channelId: string): Promise<ReadState> {
    const [stat] = await this.stats(db, userId, [channelId]);
    if (!stat) throw new NotFoundException('頻道不存在');
    const { lastReadAt, unreadCount, mentionCount } = stat;
    return { channelId, lastReadAt, unreadCount, mentionCount };
  }

  // ─────────── 即時事件 ───────────

  /**
   * 這些人剛加入頻道（已經 commit）：把他們的連線放進房間，再告訴本人與頻道裡的其他人。
   * `channelAdded` 的內容各自以本人的角度計算；沒連線的人不必算，連上來時會自己抓。
   */
  async announceJoined(channelId: string, userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    await this.realtime.sync(userIds);
    await Promise.all(
      userIds
        .filter((userId) => this.realtime.isConnected(userId))
        .map(async (userId) => {
          const [summary] = await this.summarize(userId, [channelId]);
          if (summary) this.realtime.toUser(userId, 'channelAdded', summary);
        }),
    );
    await this.announceUpdated(channelId);
  }

  /**
   * 這個人剛接手管理頻道（已經 commit）：`channelUpdated` 不帶角色，所以把他自己的摘要重送一次，
   * 客戶端收到 `channelAdded` 會整筆換掉，管理按鈕不用等重連就出現。
   */
  async announcePromoted(channelId: string, userId: string | null): Promise<void> {
    if (!userId || !this.realtime.isConnected(userId)) return;
    const [summary] = await this.summarize(userId, [channelId]);
    if (summary) this.realtime.toUser(userId, 'channelAdded', summary);
  }

  /** 名稱、說明、主題或人數變了，告訴頻道裡的每個人。 */
  async announceUpdated(channelId: string): Promise<void> {
    const channel = await this.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
      select: { id: true, name: true, description: true, topic: true, workspaceId: true },
    });
    if (!channel) return;
    const { workspaceId, ...rest } = channel;
    const memberCount = await this.prisma.channelMember.count({
      where: { channelId, user: activeUserWhere(workspaceId) },
    });
    this.realtime.toChannel(channelId, 'channelUpdated', { ...rest, memberCount });
  }

  // ─────────── 內部 ───────────

  /**
   * 人數、最後訊息、未讀、提及，一次查詢算完全部頻道。
   * 沒加入的頻道 `lastReadAt` 是 null，跟 null 比大小不成立，所以未讀是 0。
   */
  private stats(db: Db, userId: string, channelIds: string[]): Promise<ChannelStats[]> {
    return db.$queryRaw<ChannelStats[]>`
      SELECT c."id" AS "channelId",
             me."lastReadAt" AS "lastReadAt",
             (SELECT count(*)::int
                FROM "channel_members" cm
                JOIN "users" u ON u."id" = cm."userId" AND u."disabledAt" IS NULL AND u."deletedAt" IS NULL
                JOIN "workspace_members" wm ON wm."userId" = cm."userId" AND wm."workspaceId" = c."workspaceId"
               WHERE cm."channelId" = c."id") AS "memberCount",
             (SELECT m."createdAt"
                FROM "messages" m
               WHERE m."channelId" = c."id" AND m."parentId" IS NULL AND m."deletedAt" IS NULL
               ORDER BY m."createdAt" DESC
               LIMIT 1) AS "lastMessageAt",
             (SELECT count(*)::int
                FROM "messages" m
               WHERE m."channelId" = c."id" AND m."createdAt" > me."lastReadAt" AND m."senderId" <> me."userId"
                 AND m."parentId" IS NULL AND m."deletedAt" IS NULL) AS "unreadCount",
             (SELECT count(*)::int
                FROM "mentions" mt
                JOIN "messages" m ON m."id" = mt."messageId"
               WHERE mt."userId" = ${userId} AND NOT mt."read"
                 AND m."channelId" = c."id" AND m."deletedAt" IS NULL) AS "mentionCount"
        FROM "channels" c
        LEFT JOIN "channel_members" me ON me."channelId" = c."id" AND me."userId" = ${userId}
       WHERE c."id" IN (${Prisma.join(channelIds)})`;
  }

  /** 每個私訊裡自己以外的人。離職的人成員列會被清掉，全部都不在時改從發言紀錄找回是誰。 */
  private async dmPartners(
    userId: string,
    channels: Array<{ id: string; workspaceId: string }>,
  ): Promise<Map<string, UserPresence[]>> {
    const partners = new Map<string, UserPresence[]>(channels.map((c) => [c.id, []]));
    if (channels.length === 0) return partners;

    const members = await this.prisma.channelMember.findMany({
      where: { channelId: { in: [...partners.keys()] }, userId: { not: userId } },
      select: { channelId: true, user: { select: userBriefSelect } },
    });
    const colleagues = new Set(
      (
        await this.prisma.workspaceMember.findMany({
          where: {
            workspaceId: { in: [...new Set(channels.map((c) => c.workspaceId))] },
            userId: { in: [...new Set(members.map((m) => m.user.id))] },
          },
          select: { workspaceId: true, userId: true },
        })
      ).map((m) => `${m.workspaceId}/${m.userId}`),
    );
    const workspaceOf = new Map(channels.map((c) => [c.id, c.workspaceId]));
    for (const { channelId, user } of members) {
      // 已經不在這個工作空間的人，不再透露他有沒有上線
      const present = colleagues.has(`${workspaceOf.get(channelId)}/${user.id}`);
      partners.get(channelId)?.push(present ? this.withPresence(user) : { ...user, online: false });
    }

    const abandoned = channels.filter((c) => partners.get(c.id)?.length === 0).map((c) => c.id);
    if (abandoned.length > 0) {
      const spoken = await this.prisma.message.findMany({
        where: { channelId: { in: abandoned }, senderId: { not: userId } },
        distinct: ['channelId', 'senderId'],
        select: { channelId: true, sender: { select: userBriefSelect } },
      });
      for (const { channelId, sender } of spoken) partners.get(channelId)?.push({ ...sender, online: false });
    }
    for (const list of partners.values()) list.sort(byDisplayName);
    return partners;
  }

  private withPresence(user: UserBrief): UserPresence {
    return { ...user, online: this.presence.isOnline(user.id) };
  }
}
