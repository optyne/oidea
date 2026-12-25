import { BadRequestException, ForbiddenException, HttpStatus, Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { apiError, isUniqueViolation } from '../common/api-error';
import { Clock } from '../common/clock';
import { LOCKED_TX_OPTIONS } from '../common/identity-lock';
import { PrismaService } from '../common/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { ChannelAccess, ChannelAccessService } from './channel-access.service';
import { ChannelSummaryService } from './channel-summary.service';
import {
  Db,
  accessIn,
  activeHumanWhere,
  activeUserWhere,
  ensureChannelAdmin,
  insertMembers,
  lockChannels,
  releaseDeletedName,
  softDeleteChannel,
} from './channel-tx';
import { ChannelDetail, ChannelSummary } from './channel.types';
import { DefaultChannelService } from './default-channel.service';
import { OpenDmDto } from './dto/channel-members.dto';
import { CreateChannelDto } from './dto/create-channel.dto';
import { UpdateChannelDto } from './dto/update-channel.dto';

/** 私訊除了自己以外最多幾個人。 */
const MAX_DM_PARTNERS = 7;

/** 同一群人算出同一個名稱，唯一鍵 `(workspaceId, name)` 就保證只會有一個私訊。 */
const dmName = (userIds: string[]) =>
  `dm:${createHash('sha256').update([...userIds].sort().join(',')).digest('hex')}`;

const invalidMembers = (message: string) => apiError(HttpStatus.BAD_REQUEST, 'invalid_members', message);

/** 頻道、私訊與成員（規格 §5.1）。 */
@Injectable()
export class ChannelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChannelAccessService,
    private readonly defaults: DefaultChannelService,
    private readonly summaries: ChannelSummaryService,
    private readonly realtime: RealtimeService,
    private readonly clock: Clock,
  ) {}

  async list(userId: string, workspaceId: string): Promise<ChannelSummary[]> {
    await this.assertWorkspaceMember(userId, workspaceId);
    await this.defaults.ensure(workspaceId);
    await this.adoptOrphans(userId, workspaceId);
    // 接受邀請、SSO 登入等加入工作空間的入口不會通知即時服務，列頻道時一起補上房間
    await this.realtime.sync([userId]);
    const channels = await this.prisma.channel.findMany({
      where: { workspaceId, ...this.access.readableWhere(userId) },
      select: { id: true },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return this.summaries.summarize(
      userId,
      channels.map((c) => c.id),
    );
  }

  async findOne(userId: string, channelId: string): Promise<ChannelDetail> {
    await this.access.assertCanRead(userId, channelId);
    return this.summaries.detail(userId, channelId);
  }

  async create(userId: string, dto: CreateChannelDto): Promise<ChannelSummary> {
    const { workspaceId, name } = dto;
    await this.assertWorkspaceMember(userId, workspaceId);
    const invited = await this.resolvePeople(userId, workspaceId, dto.memberIds ?? []);
    const channel = await this.withFreeName(async (tx) => {
      await releaseDeletedName(tx, workspaceId, name);
      return tx.channel.create({
        data: {
          workspaceId,
          name,
          type: dto.type ?? 'public',
          description: dto.description,
          members: { create: [{ userId, role: 'admin' }, ...invited.map((id) => ({ userId: id }))] },
        },
        select: { id: true },
      });
    });
    await this.summaries.announceJoined(channel.id, [userId, ...invited]);
    return this.summaries.summary(userId, channel.id);
  }

  /** 開私訊：已經有就回原本那個。兩邊同時按也只會有一個（一句 upsert，不是先查再建）。 */
  async openDm(userId: string, { workspaceId, userIds }: OpenDmDto): Promise<ChannelSummary> {
    await this.assertWorkspaceMember(userId, workspaceId);
    const partners = await this.resolvePeople(userId, workspaceId, userIds);
    if (partners.length === 0) throw invalidMembers('請選擇自己以外的同事');
    if (partners.length > MAX_DM_PARTNERS) throw invalidMembers(`私訊最多 ${MAX_DM_PARTNERS + 1} 個人`);
    const people = [userId, ...partners];
    const name = dmName(people);
    const channel = await this.prisma.channel.upsert({
      where: { workspaceId_name: { workspaceId, name } },
      create: { workspaceId, name, type: 'dm' },
      update: { deletedAt: null },
      select: { id: true },
    });
    // 離職時成員列會被清掉；同一個人回來之後，再開私訊就補回去
    const added = await insertMembers(this.prisma, channel.id, people);
    await this.summaries.announceJoined(channel.id, added);
    return this.summaries.summary(userId, channel.id);
  }

  async update(userId: string, channelId: string, dto: UpdateChannelDto): Promise<ChannelSummary> {
    await this.withFreeName(async (tx) => {
      const { channel } = await this.lockForManaging(tx, userId, channelId);
      if (dto.name !== undefined) await releaseDeletedName(tx, channel.workspaceId, dto.name);
      await tx.channel.update({
        where: { id: channelId },
        data: { name: dto.name, description: dto.description, topic: dto.topic },
      });
    });
    await this.summaries.announceUpdated(channelId);
    return this.summaries.summary(userId, channelId);
  }

  async delete(userId: string, channelId: string): Promise<{ ok: true }> {
    await this.prisma.$transaction(async (tx) => {
      const { channel } = await this.lockForManaging(tx, userId, channelId, { notDefault: true });
      await softDeleteChannel(tx, channel, this.clock.now());
    }, LOCKED_TX_OPTIONS);
    this.realtime.toChannel(channelId, 'channelRemoved', { channelId, reason: 'deleted' });
    this.realtime.closeChannel(channelId);
    return { ok: true };
  }

  async join(userId: string, channelId: string): Promise<ChannelSummary> {
    const added = await this.prisma.$transaction(async (tx) => {
      // 先鎖再檢查：正被移出私人頻道的人，不能靠同時按「加入」又把自己加回去
      await lockChannels(tx, [channelId]);
      // 看得到就能加入：私人頻道與私訊，不在裡面的人連看都看不到
      await accessIn(tx).assertCanRead(userId, channelId);
      return insertMembers(tx, channelId, [userId]);
    }, LOCKED_TX_OPTIONS);
    await this.summaries.announceJoined(channelId, added);
    return this.summaries.summary(userId, channelId);
  }

  async leave(userId: string, channelId: string): Promise<{ ok: true }> {
    const dropped = await this.prisma.$transaction(async (tx) => {
      const { channel, member } = await this.lockForChanging(tx, userId, channelId, { notDefault: true });
      return member ? this.dropMember(tx, channel, userId) : null;
    }, LOCKED_TX_OPTIONS);
    if (dropped) await this.announceLeft(channelId, userId, 'left', dropped.promoted);
    return { ok: true };
  }

  async addMembers(userId: string, channelId: string, userIds: string[]): Promise<ChannelDetail> {
    const added = await this.prisma.$transaction(async (tx) => {
      const { channel, member } = await this.lockForChanging(tx, userId, channelId);
      if (!member) throw new ForbiddenException('非此頻道成員');
      return insertMembers(tx, channelId, await this.resolvePeople(userId, channel.workspaceId, userIds, tx));
    }, LOCKED_TX_OPTIONS);
    await this.summaries.announceJoined(channelId, added);
    return this.summaries.detail(userId, channelId);
  }

  /** 移除別人。移除自己等於離開（不必能管理），一樣回 `ChannelDetail`。 */
  async removeMember(userId: string, channelId: string, targetId: string): Promise<ChannelDetail> {
    if (targetId === userId) return this.removeSelf(userId, channelId);
    const dropped = await this.prisma.$transaction(async (tx) => {
      const { channel } = await this.lockForManaging(tx, userId, channelId, { notDefault: true });
      return this.dropMember(tx, channel, targetId);
    }, LOCKED_TX_OPTIONS);
    if (dropped.removed) await this.announceLeft(channelId, targetId, 'removed', dropped.promoted);
    return this.summaries.detail(userId, channelId);
  }

  /**
   * 離開之後不一定還看得到這個頻道，所以回的是離開那一刻的樣子：
   * 離開前先記下來，再把自己從裡面拿掉（接手管理的人也照實反映）。
   */
  private async removeSelf(userId: string, channelId: string): Promise<ChannelDetail> {
    const before = await this.findOne(userId, channelId);
    const dropped = await this.prisma.$transaction(async (tx) => {
      const access = await this.lockForChanging(tx, userId, channelId, { notDefault: true });
      return access.member ? { ...(await this.dropMember(tx, access.channel, userId)), access } : null;
    }, LOCKED_TX_OPTIONS);
    if (!dropped) return before;
    await this.announceLeft(channelId, userId, 'left', dropped.promoted);
    const members = before.members
      .filter((m) => m.userId !== userId)
      .map((m) => (m.userId === dropped.promoted ? { ...m, role: 'admin' as const } : m));
    return {
      ...before,
      members,
      memberCount: members.length,
      _count: { members: members.length },
      isMember: false,
      myRole: null,
      lastReadAt: null,
      unreadCount: 0,
      canManage: ChannelAccessService.canManage({ ...dropped.access, member: null }),
    };
  }

  // ─────────── 內部 ───────────

  private async assertWorkspaceMember(userId: string, workspaceId: string): Promise<void> {
    // undefined 會讓 Prisma 忽略這個條件，變成「是任何一個工作空間的成員」就通過
    if (typeof workspaceId !== 'string' || !workspaceId) throw new BadRequestException('請指定 workspaceId');
    const member = await this.prisma.workspaceMember.findFirst({
      where: { workspaceId, userId, workspace: { deletedAt: null } },
      select: { id: true },
    });
    if (!member) throw new ForbiddenException('非此工作空間成員');
  }

  /** 要拉進頻道的人：去重、扣掉自己；有任何一個不是這個工作空間裡沒停用的人，就整批拒絕。 */
  private async resolvePeople(
    selfId: string,
    workspaceId: string,
    userIds: string[],
    db: Db = this.prisma,
  ): Promise<string[]> {
    const wanted = [...new Set(userIds)].filter((id) => id !== selfId);
    if (wanted.length === 0) return [];
    const found = await db.user.count({ where: { id: { in: wanted }, ...activeUserWhere(workspaceId) } });
    if (found !== wanted.length) throw invalidMembers('名單裡有人不在這個工作空間，或帳號已停用');
    return wanted;
  }

  /** 鎖住頻道並確認它的成員與設定可以改（私訊不行）；`notDefault`：對「全公司」不能做的事。 */
  private async lockForChanging(
    tx: Db,
    userId: string,
    channelId: string,
    options: { notDefault?: boolean } = {},
  ): Promise<ChannelAccess> {
    await lockChannels(tx, [channelId]);
    const access = await accessIn(tx).assertCanRead(userId, channelId);
    if (access.channel.type === 'dm') {
      throw apiError(HttpStatus.BAD_REQUEST, 'cannot_modify_dm', '私訊的成員與設定不能更改');
    }
    if (options.notDefault && access.channel.isDefault) {
      throw apiError(HttpStatus.BAD_REQUEST, 'cannot_leave_default', '所有人都在這個頻道裡，不能離開、移除成員或刪除');
    }
    return access;
  }

  private async lockForManaging(
    tx: Db,
    userId: string,
    channelId: string,
    options?: { notDefault?: boolean },
  ): Promise<ChannelAccess> {
    const access = await this.lockForChanging(tx, userId, channelId, options);
    if (!ChannelAccessService.canManage(access)) throw new ForbiddenException('僅頻道管理員可執行此操作');
    return access;
  }

  /**
   * 移出成員；沒有管理員就由最早加入的人接手，私人頻道沒人了就刪除。
   * 回傳原本在不在裡面，以及接手的人（commit 之後交給 `announceLeft`）。
   */
  private async dropMember(
    tx: Db,
    channel: ChannelAccess['channel'],
    userId: string,
  ): Promise<{ removed: boolean; promoted: string | null }> {
    const { count } = await tx.channelMember.deleteMany({ where: { channelId: channel.id, userId } });
    const { inhabited, promoted } = await ensureChannelAdmin(tx, channel);
    if (!inhabited && channel.type === 'private') await softDeleteChannel(tx, channel, this.clock.now());
    return { removed: count > 0, promoted };
  }

  private async announceLeft(
    channelId: string,
    userId: string,
    reason: 'left' | 'removed',
    promoted: string | null,
  ): Promise<void> {
    this.realtime.evictFromChannel(userId, channelId);
    this.realtime.toUser(userId, 'channelRemoved', { channelId, reason });
    await this.summaries.announceUpdated(channelId);
    await this.summaries.announcePromoted(channelId, promoted);
  }

  /** 唯一的管理員離職後，私人頻道會變成沒有人能管理：跟離開頻道時一樣，由最早加入的人接手。 */
  private async adoptOrphans(userId: string, workspaceId: string): Promise<void> {
    const orphans = await this.prisma.channel.findMany({
      where: {
        workspaceId,
        type: 'private',
        deletedAt: null,
        members: { some: { userId }, none: { role: 'admin', user: activeHumanWhere(workspaceId) } },
      },
      select: { id: true, workspaceId: true },
    });
    for (const channel of orphans) {
      const { promoted } = await this.prisma.$transaction(async (tx) => {
        await lockChannels(tx, [channel.id]);
        return ensureChannelAdmin(tx, channel);
      }, LOCKED_TX_OPTIONS);
      await this.summaries.announcePromoted(channel.id, promoted);
    }
  }

  private async withFreeName<T>(write: (tx: Db) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(write, LOCKED_TX_OPTIONS);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      throw apiError(HttpStatus.CONFLICT, 'channel_name_taken', '已經有同名的頻道了');
    }
  }
}
