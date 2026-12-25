import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { PERMISSIONS, WORKSPACE_ROLES, hasPermission } from '../common/permissions';
import { CreateWorkspaceDto } from './dto/create-workspace.dto';
import { UpdateWorkspaceDto } from './dto/update-workspace.dto';
import { COMPANY_REMOVE_FORBIDDEN, CompanyService } from '../company/company.service';
import { LOCKED_TX_OPTIONS, lockUser } from '../common/identity-lock';
import { ChannelAccessService } from '../channels/channel-access.service';
import { ChannelDepartureService } from '../channels/channel-departure.service';
import { PresenceService } from '../realtime/presence.service';
import { RealtimeService } from '../realtime/realtime.service';

/** 看得到 `pendingOwnerEmail`（待移交 owner 的 email）的角色：能管 owner 的人（H2 review S4）。 */
const PENDING_OWNER_VISIBLE_ROLES = new Set(['owner', 'admin']);

/** 移除 `pendingOwnerEmail`，除非呼叫者在這個工作空間是 owner／admin。 */
function redactWorkspace<T extends { pendingOwnerEmail?: unknown }>(ws: T, role: string | null | undefined): T {
  if (role && PENDING_OWNER_VISIBLE_ROLES.has(role)) return ws;
  const { pendingOwnerEmail: _hidden, ...rest } = ws;
  return rest as T;
}

/**
 * 成員管理的 owner 規則（spec §4.4）：
 * - 只有 owner（`owner.transfer`）能指定或移交 owner，也只有 owner 能動另一位 owner。
 * - `Workspace.ownerId` 指向的主 owner 不能被移除或降級，必須先移交。
 * - 任何操作之後都至少保留一位 owner。
 */
@Injectable()
export class WorkspacesService {
  constructor(
    private prisma: PrismaService,
    private company: CompanyService,
    private channelAccess: ChannelAccessService,
    private realtime: RealtimeService,
    private presence: PresenceService,
    private departures: ChannelDepartureService,
  ) {}

  async create(userId: string, dto: CreateWorkspaceDto) {
    // 跟離職排隊（H2 review S3）：離職交易進行中送出的建立，要等它 commit、看到停用之後拒絕，
    // 否則會留下「停用的人擁有工作空間」
    return this.prisma.$transaction(async (tx: any) => {
      await lockUser(tx, userId);
      await this.assertActiveUser(tx, userId, '帳號已停用，不能建立工作空間');
      return tx.workspace.create({
        data: {
          name: dto.name,
          slug: dto.slug,
          description: dto.description,
          ownerId: userId,
          members: {
            create: { userId, role: 'owner' },
          },
        },
        include: { members: true },
      });
    }, LOCKED_TX_OPTIONS);
  }

  async findAll(userId: string) {
    const [rows, memberships] = await Promise.all([
      this.prisma.workspace.findMany({
        where: {
          deletedAt: null,
          members: { some: { userId } },
        },
        include: {
          _count: {
            select: { members: true, channels: { where: this.channelAccess.readableWhere(userId) }, projects: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.workspaceMember.findMany({ where: { userId }, select: { workspaceId: true, role: true } }),
    ]);
    const roleOf = new Map<string, string>((memberships ?? []).map((m: { workspaceId: string; role: string }) => [m.workspaceId, m.role]));
    return rows.map((w: any) => redactWorkspace(w, roleOf.get(w.id)));
  }

  async findById(userId: string, id: string) {
    const workspace = await this.prisma.workspace.findUnique({
      where: { id, deletedAt: null },
      include: {
        members: {
          include: {
            user: {
              select: {
                id: true,
                username: true,
                displayName: true,
                avatarUrl: true,
                status: true,
              },
            },
          },
        },
        // 只列自己看得到的：別人的私人頻道與私訊，連名稱都不能出現
        channels: { where: this.channelAccess.readableWhere(userId) },
        _count: { select: { projects: true } },
      },
    });

    if (!workspace) throw new NotFoundException('工作空間不存在');
    const self = workspace.members.find((m: { userId: string }) => m.userId === userId);
    if (!self) {
      throw new ForbiddenException('無權存取此工作空間');
    }

    return redactWorkspace(workspace, (self as { role?: string }).role);
  }

  async update(userId: string, id: string, dto: UpdateWorkspaceDto) {
    await this.checkPermission(userId, id, PERMISSIONS.WORKSPACE_MANAGE);
    return this.prisma.workspace.update({
      where: { id },
      data: {
        name: dto.name,
        description: dto.description,
        iconUrl: dto.iconUrl,
      },
    });
  }

  async delete(userId: string, id: string) {
    await this.checkPermission(userId, id, PERMISSIONS.WORKSPACE_DELETE);
    // 公司工作空間不能刪除（spec §4.1）：員工主檔、部門、假別都綁在它身上
    await this.company.assertNotCompanyWorkspace(id, '公司工作空間不能刪除');
    return this.prisma.workspace.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
  }

  async inviteMember(userId: string, workspaceId: string, targetUserId: string, role: string = 'member') {
    const actorRole = await this.checkPermission(userId, workspaceId, PERMISSIONS.MEMBER_MANAGE);
    // 公司工作空間的成員只由員工生命週期決定（spec §4.3「邀請」）
    await this.company.assertNotCompanyWorkspace(workspaceId);
    this.assertAssignableRole(actorRole, role);

    const existing = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
    });
    if (existing) throw new ForbiddenException('使用者已是成員');

    // 停用（離職）的人不能被加進工作空間；跟離職排隊（H2 review S3）
    const member = await this.prisma.$transaction(async (tx: any) => {
      await lockUser(tx, targetUserId);
      await this.assertActiveUser(tx, targetUserId, '使用者已停用，不能加入工作空間', true);
      return tx.workspaceMember.create({
        data: { workspaceId, userId: targetUserId, role },
      });
    }, LOCKED_TX_OPTIONS);
    await this.realtime.sync([targetUserId]);
    return member;
  }

  /**
   * 以 email 或 username 邀請既有使用者加入工作空間。對方必須已註冊；
   * 若尚未註冊，回 404 並提示由對方先完成註冊。
   */
  async inviteByIdentifier(
    userId: string,
    workspaceId: string,
    identifier: string,
    role: string = 'member',
  ) {
    const actorRole = await this.checkPermission(userId, workspaceId, PERMISSIONS.MEMBER_MANAGE);
    await this.company.assertNotCompanyWorkspace(workspaceId);
    this.assertAssignableRole(actorRole, role);

    const target = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        OR: [{ email: identifier }, { username: identifier }],
      },
      select: { id: true, email: true, username: true, displayName: true },
    });
    if (!target) {
      throw new NotFoundException(
        `找不到使用者 "${identifier}"；請對方先至 https://oidea.oadpiz.com 註冊後再邀請`,
      );
    }

    const existing = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: target.id } },
    });
    if (existing) {
      throw new ForbiddenException(`${target.displayName} 已是成員`);
    }

    const member = await this.prisma.$transaction(async (tx: any) => {
      await lockUser(tx, target.id);
      await this.assertActiveUser(tx, target.id, '使用者已停用，不能加入工作空間', true);
      return tx.workspaceMember.create({
        data: { workspaceId, userId: target.id, role },
        include: {
          user: { select: { id: true, email: true, username: true, displayName: true, avatarUrl: true } },
        },
      });
    }, LOCKED_TX_OPTIONS);
    await this.realtime.sync([target.id]);
    return member;
  }

  async removeMember(userId: string, workspaceId: string, targetUserId: string) {
    const actorRole = await this.checkPermission(userId, workspaceId, PERMISSIONS.MEMBER_MANAGE);
    // 公司工作空間的成員只由員工生命週期決定：移除（含移除自己）一律走離職，不能直接移出
    await this.company.assertNotCompanyWorkspace(workspaceId, COMPANY_REMOVE_FORBIDDEN);
    const target = await this.getMemberOrThrow(workspaceId, targetUserId);
    if (target.role === 'owner') {
      await this.assertOwnerMayLoseRole(actorRole, workspaceId, targetUserId, '移除');
    }
    const channels = await this.prisma.channel.findMany({
      where: { workspaceId, deletedAt: null, members: { some: { userId: targetUserId } } },
      select: { id: true },
    });
    // 他的 channel_members 列留著（重新邀請回來頻道還在），但頻道要當他已經離開來收拾：
    // 沒有管理員就換人接手，私人頻道沒人了就刪除
    const { removed, departure } = await this.prisma.$transaction(async (tx) => {
      const removed = await tx.workspaceMember.delete({
        where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
      });
      const joined = await this.departures.channelsOf(tx, targetUserId, workspaceId);
      return { removed, departure: await this.departures.tidy(tx, joined) };
    }, LOCKED_TX_OPTIONS);
    // 先告訴他被移出了（之後他就收不到這個工作空間的任何事件）
    this.realtime.toUser(targetUserId, 'workspaceRemoved', { workspaceId });
    // 還開著的連線立刻收不到這個工作空間的任何事件
    this.realtime.evictFromWorkspace(
      targetUserId,
      workspaceId,
      channels.map((c) => c.id),
    );
    for (const { id } of channels) {
      this.realtime.toUser(targetUserId, 'channelRemoved', { channelId: id, reason: 'removed' });
    }
    // 上面的清單是刪除前查的；照刪除後的狀態再對一次，補上中間才加入的頻道
    await this.realtime.sync([targetUserId]);
    // 留下來的人：人數少一個、誰接手管理
    await this.departures.announce(departure);
    return removed;
  }

  async updateMemberRole(userId: string, workspaceId: string, targetUserId: string, role: string) {
    const actorRole = await this.checkPermission(userId, workspaceId, PERMISSIONS.MEMBER_ROLE_MANAGE);

    if (!(WORKSPACE_ROLES as readonly string[]).includes(role)) {
      throw new ForbiddenException(`角色必須為 ${WORKSPACE_ROLES.join(' / ')}`);
    }

    // 不可直接把自己降級為 member，避免誤操作鎖死管理權。
    if (userId === targetUserId && role === 'member') {
      throw new ForbiddenException('不可將自己降為 member，請改由其他管理員操作');
    }

    const target = await this.getMemberOrThrow(workspaceId, targetUserId);
    this.assertAssignableRole(actorRole, role);
    if (target.role === 'owner' && role !== 'owner') {
      await this.assertOwnerMayLoseRole(actorRole, workspaceId, targetUserId, '降級');
    }

    const apply = (db: any) =>
      db.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
        data: { role },
        include: {
          user: {
            select: { id: true, username: true, displayName: true, avatarUrl: true },
          },
        },
      });
    if (role !== 'owner') return apply(this.prisma);
    // 升成 owner 跟離職排隊（H2 review S3）：不會在離職的 owner 檢查之後才變成 owner
    return this.prisma.$transaction(async (tx: any) => {
      await lockUser(tx, targetUserId);
      await this.assertActiveUser(tx, targetUserId, '目標使用者已停用或不存在', true);
      return apply(tx);
    }, LOCKED_TX_OPTIONS);
  }

  /**
   * 移交主 owner：目標成為 owner 並寫入 `Workspace.ownerId`，原 owner 改為 admin。
   * 只有主 owner（`Workspace.ownerId`）能做；共同 owner 雖有 `owner.transfer` 也不行，
   * 否則共同 owner 可以先把主 owner 身分移走、再移除原主 owner。
   * 目標必須是此工作空間的成員，且不是 bot、未停用、未刪除。
   */
  async transferOwnership(userId: string, workspaceId: string, rawTargetUserId: unknown) {
    await this.checkPermission(userId, workspaceId, PERMISSIONS.OWNER_TRANSFER);
    if (typeof rawTargetUserId !== 'string' || rawTargetUserId.trim() === '') {
      throw new BadRequestException('必須提供 userId');
    }
    const targetUserId: string = rawTargetUserId;
    if (targetUserId === userId) throw new BadRequestException('不可移交給自己');

    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { id: true, ownerId: true },
    });
    if (!workspace) throw new NotFoundException('工作空間不存在');
    // 主 owner 已停用、刪除或不再是成員時，共同 owner 可以接手移交，否則工作空間會卡住。
    const isMainOwner = workspace.ownerId === userId;
    if (!isMainOwner && !(await this.isMainOwnerGone(workspaceId, workspace.ownerId))) {
      throw new ForbiddenException('只有主要 owner 能移交 owner');
    }

    const target = await this.getMemberOrThrow(workspaceId, targetUserId);
    const targetUser = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, disabledAt: true, deletedAt: true, botAccount: { select: { id: true } } },
    });
    if (!targetUser || targetUser.deletedAt || targetUser.disabledAt) {
      throw new BadRequestException('目標使用者已停用或不存在');
    }
    if (targetUser.botAccount) {
      throw new BadRequestException('不可移交給 bot 帳號');
    }

    await this.prisma.$transaction(async (tx: any) => {
      // 跟目標的離職排隊（H2 review S3）：在鎖底下重讀，離職剛 commit 的話不移交（否則工作空間的 owner
      // 是停用的人、也沒有 owner 成員列）
      await lockUser(tx, targetUserId);
      await this.assertActiveUser(tx, targetUserId, '目標使用者已停用或不存在', true);
      const stillMember = await tx.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
      });
      if (!stillMember) throw new NotFoundException('此使用者不是工作空間成員');
      await tx.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId, userId: targetUserId } },
        data: { role: 'owner' },
      });
      await tx.workspace.update({
        where: { id: workspaceId },
        data: { ownerId: targetUserId },
      });
      if (isMainOwner) {
        await tx.workspaceMember.update({
          where: { workspaceId_userId: { workspaceId, userId } },
          data: { role: 'admin' },
        });
      }
    });

    return {
      workspaceId,
      ownerId: targetUserId,
      previousOwnerId: workspace.ownerId,
      previousTargetRole: target.role,
      actorNewRole: isMainOwner ? 'admin' : 'owner',
    };
  }

  /** 主 owner 帳號不存在、已刪除、已停用，或已不是此工作空間成員。 */
  private async isMainOwnerGone(workspaceId: string, ownerId: string): Promise<boolean> {
    const owner = await this.prisma.user.findUnique({
      where: { id: ownerId },
      select: { id: true, disabledAt: true, deletedAt: true },
    });
    if (!owner || owner.deletedAt || owner.disabledAt) return true;
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: ownerId } },
    });
    return !membership;
  }

  async listMembers(userId: string, workspaceId: string) {
    const self = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!self) throw new ForbiddenException('非此工作空間成員');

    // 不列停用的帳號；管理頁用的是員工管理那組接口
    const members = await this.prisma.workspaceMember.findMany({
      where: { workspaceId, user: { disabledAt: null, deletedAt: null } },
      include: {
        user: {
          select: { id: true, username: true, displayName: true, avatarUrl: true, email: true },
        },
      },
      orderBy: { joinedAt: 'asc' },
    });
    return members.map((member) => ({ ...member, online: this.presence.isOnline(member.userId) }));
  }

  // ─────────── helpers ───────────

  /** 在 user 鎖底下確認帳號沒停用、沒刪除；`badRequest` 決定回 400 還是 403。 */
  private async assertActiveUser(tx: any, userId: string, message: string, badRequest = false) {
    const u = await tx.user.findUnique({ where: { id: userId }, select: { id: true, disabledAt: true, deletedAt: true } });
    if (!u || u.disabledAt || u.deletedAt) {
      throw badRequest ? new BadRequestException(message) : new ForbiddenException(message);
    }
  }

  /** 檢查呼叫者在此工作空間有 `key` 權限，回傳其角色。 */
  private async checkPermission(userId: string, workspaceId: string, key: string): Promise<string> {
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!member) throw new ForbiddenException('非此工作空間成員');
    if (!hasPermission(member.role, key)) {
      throw new ForbiddenException(`權限不足：需要 ${key}`);
    }
    return member.role;
  }

  private async getMemberOrThrow(workspaceId: string, userId: string) {
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!member) throw new NotFoundException('此使用者不是工作空間成員');
    return member;
  }

  /** 邀請或改角色時的目標角色檢查：角色必須合法；指定 owner 只能由 owner 做。 */
  private assertAssignableRole(actorRole: string, role: string) {
    if (!(WORKSPACE_ROLES as readonly string[]).includes(role)) {
      throw new BadRequestException(`角色必須為 ${WORKSPACE_ROLES.join(' / ')}`);
    }
    if (role === 'owner' && !hasPermission(actorRole, PERMISSIONS.OWNER_TRANSFER)) {
      throw new ForbiddenException('只有 owner 能指定 owner');
    }
  }

  /** 目標目前是 owner、即將失去 owner 身分（移除或降級）時的檢查。 */
  private async assertOwnerMayLoseRole(
    actorRole: string,
    workspaceId: string,
    targetUserId: string,
    verb: string,
  ) {
    if (!hasPermission(actorRole, PERMISSIONS.OWNER_TRANSFER)) {
      throw new ForbiddenException(`只有 owner 能${verb} owner`);
    }
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { ownerId: true },
    });
    if (workspace?.ownerId === targetUserId) {
      throw new ForbiddenException(`無法${verb}主要 owner，請先移交 owner`);
    }
    const owners = await this.prisma.workspaceMember.count({
      where: { workspaceId, role: 'owner' },
    });
    if (owners <= 1) {
      throw new ForbiddenException(`工作空間至少要保留一位 owner，無法${verb}`);
    }
  }
}
