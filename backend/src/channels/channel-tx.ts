import { Prisma } from '@prisma/client';
import type { PrismaService } from '../common/prisma.service';
import { ChannelAccessService } from './channel-access.service';

/** 交易，或交易外的 PrismaService。 */
export type Db = Prisma.TransactionClient;

/** 在交易裡檢查頻道權限：規則就是 `ChannelAccessService`，只是讀的是這個交易看得到的資料。 */
export const accessIn = (tx: Db): ChannelAccessService => new ChannelAccessService(tx as PrismaService);

/**
 * 鎖住頻道，交易結束自動放開。同一個頻道的訊息寫入與成員移除都排隊做：
 * - 訊息的時間順序 = 寫入順序 = 廣播順序，「讀到這一則為止」才不會漏算；
 * - 剛被移出的人，不會用稍早查到的成員資格再寫進一則訊息。
 *
 * 一次鎖多個時固定照 id 排序，兩個交易不會互等。`FOR NO KEY UPDATE` 不擋別人新增參照這個頻道的列。
 */
export async function lockChannels(tx: Db, channelIds: string[]): Promise<void> {
  await tx.$queryRaw`
    SELECT "id" FROM "channels" WHERE "id" IN (${Prisma.join(channelIds)}) ORDER BY "id" FOR NO KEY UPDATE`;
}

/** 能用這個工作空間聊天的人：帳號沒停用，而且現在還在裡面（被移出的人，channel_members 的列還在）。 */
export const activeUserWhere = (workspaceId: string) =>
  ({
    disabledAt: null,
    deletedAt: null,
    workspaceMembers: { some: { workspaceId } },
  }) satisfies Prisma.UserWhereInput;

/** 同上，但不含 bot：bot 不會自動加入頻道，也不能登入管理頻道。 */
export const activeHumanWhere = (workspaceId: string) =>
  ({ ...activeUserWhere(workspaceId), botAccount: null }) satisfies Prisma.UserWhereInput;

/** 把人加進頻道，回傳真的新加入的人（已經在裡面的略過）。commit 之後要呼叫 `announceJoined`。 */
export async function insertMembers(db: Db, channelId: string, userIds: string[]): Promise<string[]> {
  // 固定照 id 順序寫：兩邊同時對彼此開私訊時名單順序相反，不排序的話會互相等對方剛插入的那一列而死結
  const added = await db.channelMember.createManyAndReturn({
    data: [...userIds].sort().map((userId) => ({ channelId, userId })),
    skipDuplicates: true,
    select: { userId: true },
  });
  return added.map((m) => m.userId);
}

/**
 * 頻道沒有管理員時，由最早加入的人接手。回傳頻道裡還有沒有人，以及這次接手的人
 *（commit 之後要告訴他，見 `ChannelSummaryService.announcePromoted`）。
 */
export async function ensureChannelAdmin(
  tx: Db,
  channel: { id: string; workspaceId: string },
): Promise<{ inhabited: boolean; promoted: string | null }> {
  const members = await tx.channelMember.findMany({
    where: { channelId: channel.id, user: activeHumanWhere(channel.workspaceId) },
    select: { id: true, userId: true, role: true },
    orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
  });
  if (members.length === 0 || members.some((m) => m.role === 'admin')) {
    return { inhabited: members.length > 0, promoted: null };
  }
  await tx.channelMember.update({ where: { id: members[0].id }, data: { role: 'admin' } });
  return { inhabited: true, promoted: members[0].userId };
}

/** 軟刪除頻道，並把名稱讓出來（`workspaceId, name` 是唯一鍵，不讓的話同名頻道再也建不了）。 */
export async function softDeleteChannel(tx: Db, channel: { id: string; name: string }, at: Date): Promise<void> {
  await tx.channel.update({
    where: { id: channel.id },
    data: { deletedAt: at, name: `${channel.name}:deleted:${channel.id}` },
  });
}

/** 舊版刪除頻道時沒有讓出名稱；要用這個名稱之前先處理掉。 */
export async function releaseDeletedName(tx: Db, workspaceId: string, name: string): Promise<void> {
  const row = await tx.channel.findFirst({
    where: { workspaceId, name, deletedAt: { not: null } },
    select: { id: true },
  });
  if (row) await tx.channel.update({ where: { id: row.id }, data: { name: `${name}:deleted:${row.id}` } });
}
