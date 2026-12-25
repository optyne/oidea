import { Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../common/api-error';
import { LOCKED_TX_OPTIONS } from '../common/identity-lock';
import { PrismaService } from '../common/prisma.service';
import { ChannelSummaryService } from './channel-summary.service';
import { Db, activeHumanWhere, insertMembers, releaseDeletedName } from './channel-tx';

export const DEFAULT_CHANNEL_NAME = '全公司';
const FALLBACK_NAME = '全公司公告';
const MAX_ATTEMPTS = 5;

/**
 * 「全公司」頻道：每個工作空間一個，所有成員都在裡面（規格 §5.1）。
 *
 * 不搬資料，也不在每個「加入工作空間」的入口各寫一次：列頻道與 socket 連線時補上缺的。
 * 平常只多查一兩次；兩個人同時觸發時，靠資料庫的唯一鍵與工作空間的列鎖保證只有一個。
 */
@Injectable()
export class DefaultChannelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly summaries: ChannelSummaryService,
  ) {}

  /** 確保頻道存在，而且工作空間裡沒停用的人都在裡面。 */
  async ensure(workspaceId: string): Promise<void> {
    const existing = await this.prisma.channel.findFirst({
      where: { workspaceId, isDefault: true, deletedAt: null },
      select: { id: true },
    });
    const channelId = existing?.id ?? (await this.establish(workspaceId));
    await this.enrol(workspaceId, channelId);
  }

  /** 這個人在他每個工作空間的「全公司」裡；都在的話只有一次查詢。 */
  async ensureForUser(userId: string): Promise<void> {
    const missing = await this.prisma.workspace.findMany({
      where: {
        deletedAt: null,
        members: { some: { userId } },
        channels: { none: { isDefault: true, deletedAt: null, members: { some: { userId } } } },
      },
      select: { id: true },
    });
    for (const { id } of missing) await this.ensure(id);
  }

  private async establish(workspaceId: string): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction((tx) => this.createOrPromote(tx, workspaceId), LOCKED_TX_OPTIONS);
      } catch (err) {
        // 同一刻有人建了同名頻道：重來一次就看得到它
        if (!isUniqueViolation(err) || attempt >= MAX_ATTEMPTS) throw err;
      }
    }
  }

  private async createOrPromote(tx: Db, workspaceId: string): Promise<string> {
    // 同一個工作空間排隊做，後到的直接用先到的結果
    await tx.$queryRaw`SELECT "id" FROM "workspaces" WHERE "id" = ${workspaceId} FOR NO KEY UPDATE`;
    const current = await tx.channel.findFirst({
      where: { workspaceId, isDefault: true },
      select: { id: true, deletedAt: true },
    });
    if (current) {
      if (current.deletedAt) await tx.channel.update({ where: { id: current.id }, data: { deletedAt: null } });
      return current.id;
    }
    for (let i = 0; ; i++) {
      const name = i === 0 ? DEFAULT_CHANNEL_NAME : i === 1 ? FALLBACK_NAME : `${FALLBACK_NAME} ${i}`;
      await releaseDeletedName(tx, workspaceId, name);
      const taken = await tx.channel.findUnique({
        where: { workspaceId_name: { workspaceId, name } },
        select: { id: true, type: true },
      });
      if (!taken) {
        const created = await tx.channel.create({
          data: { workspaceId, name, type: 'public', isDefault: true },
          select: { id: true },
        });
        return created.id;
      }
      if (taken.type === 'public') {
        await tx.channel.update({ where: { id: taken.id }, data: { isDefault: true } });
        // 「全公司」由工作空間 owner／admin 管理，當初建頻道的人不再有特權
        await tx.channelMember.updateMany({
          where: { channelId: taken.id, role: 'admin' },
          data: { role: 'member' },
        });
        return taken.id;
      }
      // 同名的是私人頻道：不能把它公開，換下一個名稱
    }
  }

  private async enrol(workspaceId: string, channelId: string): Promise<void> {
    const missing = await this.prisma.user.findMany({
      // bot 讀得到所在頻道的全部內容，要放進哪些頻道由管理員決定，不自動加入
      where: { ...activeHumanWhere(workspaceId), channelMembers: { none: { channelId } } },
      select: { id: true },
    });
    if (missing.length === 0) return;
    const added = await insertMembers(this.prisma, channelId, missing.map((user) => user.id));
    await this.summaries.announceJoined(channelId, added);
  }
}
