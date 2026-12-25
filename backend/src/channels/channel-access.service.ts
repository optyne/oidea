import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';

export interface ChannelAccess {
  channel: {
    id: string;
    workspaceId: string;
    name: string;
    type: string;
    isDefault: boolean;
  };
  /** 呼叫者的頻道成員資料；看得到公開頻道但還沒加入時是 null。 */
  member: { role: string; lastReadAt: Date } | null;
  /** 呼叫者在工作空間的角色（owner／admin／hr／finance／member）。 */
  workspaceRole: string;
}

/**
 * 頻道權限的唯一出處：訊息、檔案、搜尋、socket 都用這裡，不要各自再寫一套。
 *
 * - 看得到（read）：公開頻道 = 工作空間成員；私人頻道與私訊 = 頻道成員。
 * - 能發言（post）：頻道成員。
 * - 能管理（manage）：頻道管理員，或看得到這個頻道的工作空間 owner／admin；私訊沒有人能管理。
 *
 * 三種都要求「現在仍是工作空間成員」：被移出工作空間的人，channel_members 的列不會被刪。
 */
@Injectable()
export class ChannelAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async assertCanRead(userId: string, channelId: string): Promise<ChannelAccess> {
    const access = await this.load(userId, channelId);
    if (access.channel.type !== 'public' && !access.member) {
      throw new ForbiddenException('無權存取此頻道');
    }
    return access;
  }

  async assertCanPost(userId: string, channelId: string): Promise<ChannelAccess> {
    const access = await this.load(userId, channelId);
    if (!access.member) throw new ForbiddenException('非此頻道成員');
    return access;
  }

  async assertCanManage(userId: string, channelId: string): Promise<ChannelAccess> {
    const access = await this.assertCanRead(userId, channelId);
    if (!ChannelAccessService.canManage(access)) {
      throw new ForbiddenException('僅頻道管理員可執行此操作');
    }
    return access;
  }

  static canManage(access: ChannelAccess): boolean {
    if (access.channel.type === 'dm') return false;
    if (access.member?.role === 'admin') return true;
    const isWorkspaceAdmin = access.workspaceRole === 'owner' || access.workspaceRole === 'admin';
    return isWorkspaceAdmin && (access.channel.type === 'public' || access.member !== null);
  }

  /** 列表與搜尋用的條件：這個人看得到的頻道（規則同 assertCanRead）。 */
  readableWhere(userId: string): Prisma.ChannelWhereInput {
    return {
      deletedAt: null,
      workspace: { members: { some: { userId } } },
      OR: [{ type: 'public' }, { members: { some: { userId } } }],
    };
  }

  private async load(userId: string, channelId: string): Promise<ChannelAccess> {
    const channel = await this.prisma.channel.findUnique({
      where: { id: channelId },
      select: {
        id: true,
        workspaceId: true,
        name: true,
        type: true,
        isDefault: true,
        deletedAt: true,
        members: { where: { userId }, select: { role: true, lastReadAt: true } },
        workspace: { select: { members: { where: { userId }, select: { role: true } } } },
      },
    });
    if (!channel || channel.deletedAt) throw new NotFoundException('頻道不存在');
    const workspaceMember = channel.workspace.members[0];
    if (!workspaceMember) throw new ForbiddenException('非此工作空間成員');
    return {
      channel: {
        id: channel.id,
        workspaceId: channel.workspaceId,
        name: channel.name,
        type: channel.type,
        isDefault: channel.isDefault,
      },
      member: channel.members[0] ?? null,
      workspaceRole: workspaceMember.role,
    };
  }
}
