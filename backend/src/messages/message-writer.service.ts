import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { Notification, Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ChannelAccess, ChannelAccessService } from '../channels/channel-access.service';
import { Db, accessIn, lockChannels } from '../channels/channel-tx';
import { ReadState } from '../channels/channel.types';
import { ReadStateService } from '../channels/read-state.service';
import { apiError, isUniqueViolation } from '../common/api-error';
import { Clock } from '../common/clock';
import { LOCKED_TX_OPTIONS } from '../common/identity-lock';
import { PrismaService } from '../common/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { MessageDraft, MessageInput, toDraft } from './message-draft';
import { MessageNotifier } from './message-notifier.service';
import { MessagePresenter, messageSelect } from './message-presenter';
import { MessageDto } from './message.types';

type Channel = ChannelAccess['channel'];

/** 交易裡寫好、等 commit 之後要送出去的東西。 */
interface Posted {
  message: MessageDto;
  /** 討論串回覆才有：主訊息現在有幾則回覆。 */
  parentReplyCount?: number;
  notifications: Notification[];
  /** 發送者自己的已讀位置（發了訊息就是看到這裡了）。 */
  read?: ReadState;
}

/**
 * 寫入新訊息的唯一路徑：一般、廣播、排程、自動化、bot、AI 都走這裡，
 * 權限、附件、提及、未讀與廣播出去的內容才會一致。
 *
 * 每次寫入都先鎖住頻道，全部寫完、commit 之後才廣播。
 */
@Injectable()
export class MessageWriterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChannelAccessService,
    private readonly readState: ReadStateService,
    private readonly presenter: MessagePresenter,
    private readonly notifier: MessageNotifier,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
    private readonly clock: Clock,
  ) {}

  /** `isNew` 是 false 表示這個 `clientId` 已經送過：回原本那則，不再廣播、不再通知。 */
  async send(
    senderId: string,
    channelId: string,
    input: MessageInput,
  ): Promise<{ message: MessageDto; isNew: boolean }> {
    const draft = toDraft(input);
    const earlier = await this.findSent(senderId, draft.clientId);
    if (earlier) return { message: earlier, isNew: false };

    let posted: Posted;
    try {
      posted = await this.prisma.$transaction(async (tx) => {
        await lockChannels(tx, [channelId]);
        const { channel } = await accessIn(tx).assertCanPost(senderId, channelId);
        return this.write(tx, senderId, channel, draft);
      }, LOCKED_TX_OPTIONS);
    } catch (err) {
      // 同一個 clientId 同時送了兩次、另一個先寫進去。交易已經中止，要在外面重查
      const winner = isUniqueViolation(err) ? await this.findSent(senderId, draft.clientId) : null;
      if (!winner) throw err;
      return { message: winner, isNew: false };
    }
    await this.publish([posted]);
    return { message: posted.message, isNew: true };
  }

  /** 同樣的內容發到多個頻道，全有全無：任何一個頻道不能發，就一則都不寫。 */
  async broadcast(
    senderId: string,
    channelIds: string[],
    input: MessageInput,
  ): Promise<{ broadcastId: string; messages: MessageDto[] }> {
    const targets = [...new Set(channelIds)];
    if (targets.length === 0) throw new BadRequestException('channelIds 不可為空');
    const draft = toDraft(input);
    const broadcastId = randomUUID();
    const posted = await this.prisma.$transaction(async (tx) => {
      await lockChannels(tx, targets);
      const channels: Channel[] = [];
      for (const id of targets) channels.push((await accessIn(tx).assertCanPost(senderId, id)).channel);
      if (new Set(channels.map((c) => c.workspaceId)).size > 1) {
        throw new BadRequestException('廣播範圍需在同一工作空間內');
      }
      const results: Posted[] = [];
      for (const channel of channels) results.push(await this.write(tx, senderId, channel, draft, broadcastId));
      return results;
    }, LOCKED_TX_OPTIONS);
    await this.publish(posted);
    return { broadcastId, messages: posted.map((p) => p.message) };
  }

  /**
   * AI 助手的回覆。它不是頻道成員，所以不檢查成員資格；也不觸發提及，免得模型產生的文字到處通知人。
   * 給了 `parentId` 就回在那個討論串裡。
   */
  async sendAsAssistant(
    assistantId: string,
    channelId: string,
    content: string,
    parentId: string | null = null,
  ): Promise<MessageDto> {
    const posted = await this.prisma.$transaction(async (tx): Promise<Posted> => {
      await lockChannels(tx, [channelId]);
      const channel = await tx.channel.findFirst({ where: { id: channelId, deletedAt: null }, select: { id: true } });
      if (!channel) throw new NotFoundException('頻道不存在');
      if (parentId) await this.assertOpenThread(tx, channelId, parentId);
      const id = await this.insert(tx, assistantId, channelId, toDraft({ content, parentId: parentId ?? undefined }));
      const message = await this.load(tx, id);
      if (!parentId) return { message, notifications: [] };
      const parentReplyCount = await tx.message.count({ where: { parentId, deletedAt: null } });
      return { message, notifications: [], parentReplyCount };
    }, LOCKED_TX_OPTIONS);
    await this.publish([posted]);
    return posted.message;
  }

  // ─────────── 內部 ───────────

  /** 這個人用這個 `clientId` 送過的訊息。頻道現在看不到了就照一般規則拒絕。 */
  private async findSent(senderId: string, clientId: string | null): Promise<MessageDto | null> {
    if (!clientId) return null;
    const row = await this.prisma.message.findUnique({
      where: { senderId_clientId: { senderId, clientId } },
      select: messageSelect,
    });
    if (!row) return null;
    await this.access.assertCanRead(senderId, row.channelId);
    return this.presenter.toDto(row);
  }

  private async write(
    tx: Db,
    senderId: string,
    channel: Channel,
    draft: MessageDraft,
    broadcastId?: string,
  ): Promise<Posted> {
    if (draft.parentId) await this.assertOpenThread(tx, channel.id, draft.parentId);
    const metadata =
      draft.type === 'whiteboard'
        ? await this.whiteboardCard(tx, channel.workspaceId, draft.metadata)
        : draft.metadata;
    const id = await this.insert(tx, senderId, channel.id, { ...draft, metadata }, broadcastId);
    await this.attach(tx, senderId, channel, id, draft.fileIds);
    const message = await this.load(tx, id);
    const notifications = await this.notifier.notify(tx, channel, message);
    if (draft.parentId) {
      const parentReplyCount = await tx.message.count({ where: { parentId: draft.parentId, deletedAt: null } });
      return { message, notifications, parentReplyCount };
    }
    const read = await this.readState.advanceTo(tx, senderId, channel.id, message.createdAt);
    return { message, notifications, read };
  }

  private async insert(
    tx: Db,
    senderId: string,
    channelId: string,
    draft: MessageDraft,
    broadcastId?: string,
  ): Promise<string> {
    const { id } = await tx.message.create({
      data: {
        channelId,
        senderId,
        parentId: draft.parentId,
        broadcastId,
        clientId: draft.clientId,
        type: draft.type,
        content: draft.content,
        metadata: (draft.metadata as Prisma.InputJsonObject | null) ?? undefined,
        createdAt: await this.nextTimestamp(tx, channelId),
      },
      select: { id: true },
    });
    return id;
  }

  private async load(tx: Db, id: string): Promise<MessageDto> {
    return this.presenter.toDto(await tx.message.findUniqueOrThrow({ where: { id }, select: messageSelect }));
  }

  /**
   * 訊息時間：頻道裡嚴格遞增，而且晚於每個人的已讀位置。
   * 時間一樣的話，「讀到上一則為止」就會把這一則也算成看過。
   */
  private async nextTimestamp(tx: Db, channelId: string): Promise<Date> {
    const [{ latest }] = await tx.$queryRaw<[{ latest: Date | null }]>`
      SELECT greatest(
               (SELECT max("createdAt") FROM "messages" WHERE "channelId" = ${channelId}),
               (SELECT max("lastReadAt") FROM "channel_members" WHERE "channelId" = ${channelId})
             ) AS "latest"`;
    return new Date(Math.max(this.clock.now().getTime(), latest ? latest.getTime() + 1 : 0));
  }

  private async assertOpenThread(tx: Db, channelId: string, parentId: string): Promise<void> {
    const parent = await tx.message.findFirst({
      where: { id: parentId, channelId, parentId: null, deletedAt: null },
      select: { id: true },
    });
    if (!parent) throw apiError(HttpStatus.BAD_REQUEST, 'invalid_parent', '要回覆的訊息不存在或已刪除');
  }

  /** 附件只認「自己上傳、同工作空間、還沒附到別處」的；一句條件更新，兩則訊息同時搶同一個檔案只有一則搶得到。 */
  private async attach(
    tx: Db,
    senderId: string,
    channel: Channel,
    messageId: string,
    fileIds: string[],
  ): Promise<void> {
    if (fileIds.length === 0) return;
    const { count } = await tx.file.updateMany({
      where: {
        id: { in: fileIds },
        uploaderId: senderId,
        workspaceId: channel.workspaceId,
        messageId: null,
        deletedAt: null,
        internal: false,
        OR: [{ channelId: null }, { channelId: channel.id }],
      },
      data: { messageId, channelId: channel.id },
    });
    if (count !== fileIds.length) {
      throw apiError(HttpStatus.BAD_REQUEST, 'invalid_files', '附件不存在、不是你上傳的，或已經附在別的訊息');
    }
  }

  private async whiteboardCard(
    tx: Db,
    workspaceId: string,
    metadata: Record<string, unknown> | null,
  ): Promise<Record<string, unknown>> {
    const id = metadata?.whiteboardId;
    const board =
      typeof id === 'string'
        ? await tx.whiteboard.findFirst({ where: { id, workspaceId, deletedAt: null }, select: { title: true } })
        : null;
    if (!board) throw apiError(HttpStatus.BAD_REQUEST, 'invalid_whiteboard', '找不到這個白板');
    return { whiteboardId: id, title: board.title };
  }

  private async publish(posted: Posted[]): Promise<void> {
    for (const { message, parentReplyCount, read } of posted) {
      this.realtime.toChannel(
        message.channelId,
        'newMessage',
        parentReplyCount === undefined ? message : { ...message, parentReplyCount },
      );
      if (read) this.realtime.toUser(message.senderId, 'channelRead', read);
    }
    await this.notifications.deliver(posted.flatMap((p) => p.notifications));
  }
}
