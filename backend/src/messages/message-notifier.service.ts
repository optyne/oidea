import { Injectable } from '@nestjs/common';
import { Notification, Prisma } from '@prisma/client';
import type { ChannelAccess } from '../channels/channel-access.service';
import { Db, activeUserWhere } from '../channels/channel-tx';
import { extractMentionTokens, toPreview } from '../common/mentions.util';
import { NotificationsService } from '../notifications/notifications.service';
import type { MessageDto } from './message.types';

type Channel = ChannelAccess['channel'];
type Message = Pick<MessageDto, 'id' | 'channelId' | 'parentId' | 'content' | 'sender'>;

/** 看得到這個頻道的人：公開頻道 = 工作空間成員；私人與私訊 = 頻道成員。都不含停用的帳號。 */
const readersOf = (channel: Channel): Prisma.UserWhereInput => ({
  ...activeUserWhere(channel.workspaceId),
  ...(channel.type === 'public' ? {} : { channelMembers: { some: { channelId: channel.id } } }),
});

const linkTo = (message: Pick<Message, 'id' | 'channelId' | 'parentId'>): string =>
  `/chat/channel/${message.channelId}?messageId=${message.id}${message.parentId ? `&thread=${message.parentId}` : ''}`;

/**
 * 訊息的提及與通知（規格 §4「提及的寫法」、§5.2「通知」）。
 * 都在呼叫者的交易裡寫入；回傳的通知要等 commit 之後才交給 `NotificationsService.deliver`。
 */
@Injectable()
export class MessageNotifier {
  constructor(private readonly notifications: NotificationsService) {}

  /** 新訊息：通知被提到的人；討論串回覆再通知參與過的人。每個人最多一則。 */
  async notify(tx: Db, channel: Channel, message: Message): Promise<Notification[]> {
    const mentioned = await this.mentionedIn(tx, channel, message);
    const followers = await this.followersOf(tx, channel, message, mentioned);
    return [
      ...(await this.addMentions(tx, channel, message, mentioned)),
      ...(await this.write(tx, message, followers, 'thread_reply', this.titleOf(channel, message, '回覆了討論串'))),
    ];
  }

  /** 編輯：只通知新提到的人；之前發出去的通知換成新的內容預覽。 */
  async revise(tx: Db, channel: Channel, message: Message): Promise<Notification[]> {
    const notified = await this.notifiedAbout(tx, message);
    await tx.notification.updateMany({
      where: { userId: { in: notified.all }, link: linkTo(message) },
      data: { content: toPreview(message.content ?? '') || null },
    });
    const mentioned = await this.mentionedIn(tx, channel, message);
    return this.addMentions(
      tx,
      channel,
      message,
      mentioned.filter((id) => !notified.mentioned.has(id)),
    );
  }

  /**
   * 刪除：通知裡有內容預覽，跟訊息一起消失。
   * 回傳因此少了未讀通知的人；commit 之後交給 `NotificationsService.pushUnreadCount`，鈴鐺數字才會跟著降。
   */
  async retract(tx: Db, message: Pick<Message, 'id' | 'channelId' | 'parentId'>): Promise<string[]> {
    const { all } = await this.notifiedAbout(tx, message);
    const where = { userId: { in: all }, link: linkTo(message) };
    const unread = await tx.notification.findMany({
      where: { ...where, read: false },
      distinct: ['userId'],
      select: { userId: true },
    });
    await tx.notification.deleteMany({ where });
    return unread.map((n) => n.userId);
  }

  private async mentionedIn(tx: Db, channel: Channel, message: Message): Promise<string[]> {
    const { structuredIds, usernames, everyone } = extractMentionTokens(message.content ?? '');
    if (structuredIds.length === 0 && usernames.length === 0 && !everyone) return [];
    const users = await tx.user.findMany({
      where: {
        AND: [readersOf(channel), { id: { not: message.sender.id } }],
        OR: [
          { id: { in: structuredIds } },
          { username: { in: usernames } },
          ...(everyone ? [{ channelMembers: { some: { channelId: channel.id } } }] : []),
        ],
      },
      select: { id: true },
    });
    return users.map((u) => u.id);
  }

  private async addMentions(
    tx: Db,
    channel: Channel,
    message: Message,
    userIds: string[],
  ): Promise<Notification[]> {
    if (userIds.length === 0) return [];
    await tx.mention.createMany({ data: userIds.map((userId) => ({ messageId: message.id, userId })) });
    return this.write(tx, message, userIds, 'mention', this.titleOf(channel, message, '提到你'));
  }

  /** 主訊息的作者與之前回覆過的人，扣掉自己、已經因提及收到通知的、看不到頻道的。 */
  private async followersOf(
    tx: Db,
    channel: Channel,
    message: Message,
    mentioned: string[],
  ): Promise<string[]> {
    if (!message.parentId) return [];
    const participants = await tx.message.findMany({
      where: {
        OR: [{ id: message.parentId }, { parentId: message.parentId, deletedAt: null }],
        senderId: { notIn: [message.sender.id, ...mentioned] },
        sender: readersOf(channel),
      },
      distinct: ['senderId'],
      select: { senderId: true },
    });
    return participants.map((m) => m.senderId);
  }

  /** 可能收到過這則訊息通知的人：被提到的，加上討論串裡發過言的。 */
  private async notifiedAbout(
    tx: Db,
    message: Pick<Message, 'id' | 'parentId'>,
  ): Promise<{ mentioned: Set<string>; all: string[] }> {
    const mentions = await tx.mention.findMany({ where: { messageId: message.id }, select: { userId: true } });
    const participants = message.parentId
      ? await tx.message.findMany({
          where: { OR: [{ id: message.parentId }, { parentId: message.parentId }] },
          distinct: ['senderId'],
          select: { senderId: true },
        })
      : [];
    const mentioned = new Set(mentions.map((m) => m.userId));
    return { mentioned, all: [...new Set([...mentioned, ...participants.map((m) => m.senderId)])] };
  }

  private write(
    tx: Db,
    message: Message,
    userIds: string[],
    type: 'mention' | 'thread_reply',
    title: string,
  ): Promise<Notification[]> {
    const content = toPreview(message.content ?? '') || null;
    const link = linkTo(message);
    return this.notifications.write(
      tx,
      userIds.map((userId) => ({ userId, type, title, content, link })),
    );
  }

  private titleOf(channel: Channel, message: Message, action: string): string {
    const place = channel.type === 'dm' ? '在私訊中' : `在 #${channel.name} `;
    return `${message.sender.displayName} ${place}${action}`;
  }
}
