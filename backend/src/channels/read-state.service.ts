import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Clock } from '../common/clock';
import { LOCKED_TX_OPTIONS } from '../common/identity-lock';
import { PrismaService } from '../common/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { ChannelAccessService } from './channel-access.service';
import { ChannelSummaryService } from './channel-summary.service';
import { Db, lockChannels } from './channel-tx';
import { ReadState } from './channel.types';

/**
 * 已讀（規格 §5.1「標記已讀」）。
 *
 * `lastReadAt` 只會往前。主訊息的提及與通知看 `lastReadAt`；討論串的提及在打開頻道時一起算看過，
 * 但討論串的通知要打開那個討論串（`threadId`）才算看過。
 */
@Injectable()
export class ReadStateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChannelAccessService,
    private readonly summaries: ChannelSummaryService,
    private readonly realtime: RealtimeService,
    private readonly clock: Clock,
  ) {}

  async markRead(
    userId: string,
    channelId: string,
    target: { lastMessageId?: string; threadId?: string },
  ): Promise<ReadState> {
    await this.access.assertCanRead(userId, channelId);
    const { changed, state } = await this.prisma.$transaction(async (tx) => {
      const changed = target.threadId
        ? await this.markThread(tx, userId, channelId, target.threadId)
        : await this.advance(tx, userId, channelId, await this.resolvePosition(tx, channelId, target.lastMessageId));
      return { changed, state: await this.summaries.readState(tx, userId, channelId) };
    }, LOCKED_TX_OPTIONS);
    if (changed) this.realtime.toUser(userId, 'channelRead', state);
    return state;
  }

  /** 發了訊息就是看到那裡了：在發訊息的交易裡推進發送者的已讀位置，commit 後由呼叫者送 `channelRead`。 */
  async advanceTo(tx: Db, userId: string, channelId: string, at: Date): Promise<ReadState> {
    await this.advance(tx, userId, channelId, at);
    return this.summaries.readState(tx, userId, channelId);
  }

  /**
   * 把已讀位置推到 `at`，並把因此看過的提及與通知標成已讀。回傳有沒有變動。
   * 還沒加入公開頻道的人沒有已讀位置，只處理提及與通知。
   */
  private async advance(tx: Db, userId: string, channelId: string, at: Date): Promise<boolean> {
    const moved = await tx.channelMember.updateMany({
      where: { channelId, userId, lastReadAt: { lt: at } },
      data: { lastReadAt: at },
    });
    const member = await tx.channelMember.findUnique({
      where: { channelId_userId: { channelId, userId } },
      select: { lastReadAt: true },
    });
    // 參數的型別是 timestamptz、欄位是存 UTC 的 timestamp，直接比會照資料庫的時區換算而差好幾個小時
    const upTo = Prisma.sql`(${member?.lastReadAt ?? at}::timestamptz AT TIME ZONE 'UTC')`;
    const mentions = await this.markMentions(
      tx,
      userId,
      channelId,
      Prisma.sql`(m."parentId" IS NOT NULL OR m."createdAt" <= ${upTo})`,
    );
    const notifications = await this.markNotifications(
      tx,
      userId,
      channelId,
      Prisma.sql`m."parentId" IS NULL AND m."createdAt" <= ${upTo}`,
    );
    return moved.count + mentions + notifications > 0;
  }

  private async markThread(tx: Db, userId: string, channelId: string, threadId: string): Promise<boolean> {
    const root = await tx.message.findFirst({
      where: { id: threadId, channelId, parentId: null },
      select: { id: true },
    });
    if (!root) throw new BadRequestException('threadId 不是這個頻道的主訊息');
    const inThread = Prisma.sql`m."parentId" = ${threadId}`;
    const mentions = await this.markMentions(tx, userId, channelId, inThread);
    const notifications = await this.markNotifications(tx, userId, channelId, inThread);
    return mentions + notifications > 0;
  }

  private async resolvePosition(tx: Db, channelId: string, lastMessageId?: string): Promise<Date> {
    if (lastMessageId) {
      const message = await tx.message.findFirst({
        where: { id: lastMessageId, channelId },
        select: { createdAt: true },
      });
      if (!message) throw new BadRequestException('lastMessageId 不是這個頻道的訊息');
      return message.createdAt;
    }
    // 沒指定就是「到現在為止都看過」。先等正在寫的訊息寫完再取時間，
    // 否則一則時間較早、但還沒 commit 的訊息，會在沒人看過的情況下變成已讀
    await lockChannels(tx, [channelId]);
    const latest = await tx.message.findFirst({
      where: { channelId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    // 連續送出的訊息時間會往後錯開，最後一則可能比現在晚幾毫秒
    const now = this.clock.now();
    return latest && latest.createdAt > now ? latest.createdAt : now;
  }

  // 兩個更新都先照固定順序鎖列：同一個人的兩個分頁同時標記時，不會互相等成死結

  private markMentions(tx: Db, userId: string, channelId: string, seen: Prisma.Sql): Promise<number> {
    return tx.$executeRaw`
      UPDATE "mentions" SET "read" = true WHERE "id" IN (
        SELECT mt."id"
          FROM "mentions" mt
          JOIN "messages" m ON m."id" = mt."messageId"
         WHERE mt."userId" = ${userId} AND NOT mt."read" AND m."channelId" = ${channelId} AND ${seen}
         ORDER BY mt."id"
           FOR UPDATE OF mt)`;
  }

  /**
   * 通知只記了連結，從連結裡的 `messageId` 找回是哪一則訊息。
   * 照時間鎖列，跟「全部已讀」走索引 `(userId, read, createdAt)` 的順序一樣。
   */
  private markNotifications(tx: Db, userId: string, channelId: string, seen: Prisma.Sql): Promise<number> {
    return tx.$executeRaw`
      UPDATE "notifications" SET "read" = true WHERE "id" IN (
        SELECT n."id"
          FROM "notifications" n
          JOIN "messages" m ON m."id" = substring(n."link" from '[?]messageId=([^&]+)')
         WHERE n."userId" = ${userId} AND NOT n."read"
           AND n."link" LIKE ${`/chat/channel/${channelId}?messageId=%`}
           AND m."channelId" = ${channelId} AND ${seen}
         ORDER BY n."createdAt", n."id"
           FOR UPDATE OF n)`;
  }
}
