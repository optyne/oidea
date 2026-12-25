import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Notification, Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';

export interface NewNotification {
  userId: string;
  type: string;
  title: string;
  content?: string | null;
  link?: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
  ) {}

  /** 寫入一則通知，並即時送給本人。 */
  async create(data: NewNotification): Promise<Notification> {
    const notification = await this.prisma.notification.create({ data });
    await this.deliver([notification]);
    return notification;
  }

  /** 在呼叫者的交易裡寫入；commit 之後再把結果交給 `deliver`。 */
  async write(tx: Prisma.TransactionClient, data: NewNotification[]): Promise<Notification[]> {
    return data.length === 0 ? [] : tx.notification.createManyAndReturn({ data });
  }

  /** 即時送給本人的每個分頁。通知已經存好了，這裡失敗只記 log；沒連線的人下次打開就看得到。 */
  async deliver(notifications: Notification[]): Promise<void> {
    const online = notifications.filter((n) => this.realtime.isConnected(n.userId));
    if (online.length === 0) return;
    try {
      const counts = await this.prisma.notification.groupBy({
        by: ['userId'],
        where: { userId: { in: online.map((n) => n.userId) }, read: false },
        _count: true,
      });
      const unread = new Map(counts.map((c) => [c.userId, c._count]));
      for (const notification of online) {
        const unreadCount = unread.get(notification.userId) ?? 0;
        this.realtime.toUser(notification.userId, 'notification', { notification, unreadCount });
      }
    } catch (err) {
      this.logger.warn(`notification delivery failed: ${(err as Error).message}`);
    }
  }

  /**
   * 通知被標成已讀或刪掉之後（已經 commit）：把最新的未讀數送給這些人的每個分頁。
   * 跟 `deliver` 一樣，失敗只記 log；沒連線的人不必算。
   */
  async pushUnreadCount(userIds: Iterable<string>): Promise<void> {
    const online = [...new Set(userIds)].filter((userId) => this.realtime.isConnected(userId));
    if (online.length === 0) return;
    try {
      const counts = await this.prisma.notification.groupBy({
        by: ['userId'],
        where: { userId: { in: online }, read: false },
        _count: true,
      });
      const unread = new Map(counts.map((c) => [c.userId, c._count]));
      for (const userId of online) {
        this.realtime.toUser(userId, 'notificationsChanged', { unreadCount: unread.get(userId) ?? 0 });
      }
    } catch (err) {
      this.logger.warn(`unread count push failed: ${(err as Error).message}`);
    }
  }

  async findByUser(userId: string, unreadOnly: boolean = false) {
    return this.prisma.notification.findMany({
      where: {
        userId,
        ...(unreadOnly && { read: false }),
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  /** 訊息刪除時通知也會跟著刪，所以「通知不存在」是正常會遇到的情況。 */
  async markAsRead(userId: string, notificationId: string): Promise<Notification> {
    const [notification] = await this.prisma.notification.updateManyAndReturn({
      where: { id: notificationId, userId },
      data: { read: true },
    });
    if (!notification) throw new NotFoundException('通知不存在');
    await this.pushUnreadCount([userId]);
    return notification;
  }

  /** 照時間鎖列，跟 `ReadStateService` 標記頻道已讀的順序一樣；同時發生時才不會互相等成死結。 */
  async markAllAsRead(userId: string): Promise<{ count: number }> {
    const count = await this.prisma.$executeRaw`
      UPDATE "notifications" SET "read" = true WHERE "id" IN (
        SELECT "id" FROM "notifications"
         WHERE "userId" = ${userId} AND NOT "read"
         ORDER BY "createdAt", "id"
           FOR UPDATE)`;
    if (count > 0) await this.pushUnreadCount([userId]);
    return { count };
  }

  async getUnreadCount(userId: string) {
    return this.prisma.notification.count({
      where: { userId, read: false },
    });
  }
}
