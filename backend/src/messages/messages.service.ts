import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AiService } from '../ai/ai.service';
import { ChannelAccessService } from '../channels/channel-access.service';
import { Db, accessIn, lockChannels } from '../channels/channel-tx';
import { storableText } from '../channels/chat-text';
import { Clock } from '../common/clock';
import { LOCKED_TX_OPTIONS } from '../common/identity-lock';
import { PrismaService } from '../common/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RealtimeService } from '../realtime/realtime.service';
import { legacyObjectKey } from '../files/file-content';
import { StorageService } from '../storage/storage.service';
import { BroadcastMessageDto } from './dto/broadcast-message.dto';
import { ConvertMessageToTaskDto } from './dto/convert-to-task.dto';
import { CreateMessageDto } from './dto/create-message.dto';
import { emptyMessage, toContent } from './message-draft';
import { MessageNotifier } from './message-notifier.service';
import { MessagePresenter, messageSelect, reactionOrder, reactionSelect } from './message-presenter';
import { MessageWriterService } from './message-writer.service';
import { MessageDeleted, MessageDto, MessagePin, MessageReactions } from './message.types';
import { limitParam, textParam, timeParam } from './page-params';

/** 列表的查詢參數；全部來自網址，型別與內容都不可信。 */
export interface PageQuery {
  before?: unknown;
  around?: unknown;
  /** 舊前端用的：這個時間之前的訊息。 */
  cursor?: unknown;
  limit?: unknown;
}

type Position = { id: string; createdAt: Date };

const SEARCH_LIMIT = 50;
const MAX_QUERY_LENGTH = 200;
const MAX_EMOJI_LENGTH = 64;

/** 畫面上看得到的訊息：沒刪除的，或刪除了但底下還有回覆（空殼）。 */
const visible: Prisma.MessageWhereInput = {
  OR: [{ deletedAt: null }, { replies: { some: { deletedAt: null } } }],
};

const newestFirst = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.MessageOrderByWithRelationInput[];
const oldestFirst = [{ createdAt: 'asc' }, { id: 'asc' }] satisfies Prisma.MessageOrderByWithRelationInput[];

// 舊訊息可能有完全相同的時間，所以連 id 一起比
const olderThan = ({ id, createdAt }: Position): Prisma.MessageWhereInput => ({
  OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }],
});
const newerThan = ({ id, createdAt }: Position): Prisma.MessageWhereInput => ({
  OR: [{ createdAt: { gt: createdAt } }, { createdAt, id: { gt: id } }],
});

/** 訊息的讀取、編輯、刪除、表情與釘選（規格 §5.2）。新訊息的寫入在 `MessageWriterService`。 */
@Injectable()
export class MessagesService {
  private readonly logger = new Logger(MessagesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChannelAccessService,
    private readonly writer: MessageWriterService,
    private readonly presenter: MessagePresenter,
    private readonly notifier: MessageNotifier,
    private readonly notifications: NotificationsService,
    private readonly realtime: RealtimeService,
    private readonly storage: StorageService,
    private readonly clock: Clock,
    // AI 模組可以關閉
    @Optional() @Inject(AiService) private readonly ai: AiService | null,
  ) {}

  // ─────────── 發送 ───────────

  async create(userId: string, dto: CreateMessageDto): Promise<MessageDto> {
    const { message, isNew } = await this.writer.send(userId, dto.channelId, dto);
    // @ai 會觸發回覆；不等它，也不讓它的錯誤影響送訊息
    if (isNew) {
      void this.ai
        ?.handleAiMention({
          messageId: message.id,
          channelId: message.channelId,
          parentId: message.parentId,
          content: message.content,
          actorId: userId,
        })
        .catch((err: Error) => this.logger.warn(`AI reply failed: ${err.message}`));
    }
    return message;
  }

  /** C-16：一次把同樣內容發到多個頻道，全有全無。 */
  broadcast(userId: string, dto: BroadcastMessageDto): Promise<{ broadcastId: string; messages: MessageDto[] }> {
    return this.writer.broadcast(userId, dto.channelIds, dto);
  }

  // ─────────── 讀取 ───────────

  async findOne(userId: string, messageId: string): Promise<MessageDto> {
    const row = await this.prisma.message.findUnique({ where: { id: messageId }, select: messageSelect });
    if (!row) throw new NotFoundException('訊息不存在');
    await this.access.assertCanRead(userId, row.channelId);
    if (row.deletedAt && row._count.replies === 0) throw new NotFoundException('訊息不存在');
    return this.presenter.toDto(row);
  }

  /** 頻道的主訊息，新到舊。`around`：那一則前後各一半；`before`：比那一則更早的。 */
  async findByChannel(userId: string, channelId: string, page: PageQuery): Promise<MessageDto[]> {
    await this.access.assertCanRead(userId, channelId);
    const limit = limitParam(page.limit, 50);
    const main: Prisma.MessageWhereInput = { channelId, parentId: null, AND: visible };

    const around = textParam(page.around);
    const center = around && (await this.positionOf(channelId, around));
    if (center) {
      const newer = Math.floor(limit / 2);
      const [after, upTo] = await Promise.all([
        this.load({ AND: [main, newerThan(center)] }, oldestFirst, newer),
        this.load({ AND: [main, { NOT: newerThan(center) }] }, newestFirst, limit - newer),
      ]);
      return [...after.reverse(), ...upTo];
    }

    const before = textParam(page.before);
    if (before) {
      const position = await this.positionOf(channelId, before);
      return position ? this.load({ AND: [main, olderThan(position)] }, newestFirst, limit) : [];
    }

    const cursor = timeParam(page.cursor);
    return this.load({ AND: [main, cursor ? { createdAt: { lt: cursor } } : {}] }, newestFirst, limit);
  }

  /** 討論串的回覆，舊到新；超過 `limit` 則時給最近的。 */
  async findThread(userId: string, parentId: string, page: PageQuery): Promise<MessageDto[]> {
    const parent = await this.prisma.message.findUnique({ where: { id: parentId }, select: { channelId: true } });
    if (!parent) throw new NotFoundException('訊息不存在');
    await this.access.assertCanRead(userId, parent.channelId);

    const older: Prisma.MessageWhereInput[] = [];
    const before = textParam(page.before);
    if (before) {
      const position = await this.prisma.message.findFirst({
        where: { id: before, parentId },
        select: { id: true, createdAt: true },
      });
      if (!position) return [];
      older.push(olderThan(position));
    }
    const cursor = timeParam(page.cursor);
    if (cursor) older.push({ createdAt: { lt: cursor } });

    const replies = await this.load(
      { parentId, deletedAt: null, AND: older },
      newestFirst,
      limitParam(page.limit, 100),
    );
    return replies.reverse();
  }

  async search(userId: string, channelId: string, query: unknown): Promise<MessageDto[]> {
    await this.access.assertCanRead(userId, channelId);
    const text = textParam(query)?.trim();
    if (!text) return [];
    if (text.length > MAX_QUERY_LENGTH) throw new BadRequestException(`搜尋文字最長 ${MAX_QUERY_LENGTH} 字`);
    // `%`、`_`、`\` 是 LIKE 的萬用字元，使用者要找的是這些字本身
    const contains = text.replace(/[\\%_]/g, '\\$&');
    return this.load(
      { channelId, deletedAt: null, content: { contains, mode: 'insensitive' } },
      newestFirst,
      SEARCH_LIMIT,
    );
  }

  async findPinned(userId: string, channelId: string) {
    await this.access.assertCanRead(userId, channelId);
    const pins = await this.prisma.pinnedMessage.findMany({
      where: { channelId, message: { deletedAt: null } },
      select: {
        id: true,
        channelId: true,
        messageId: true,
        pinnedBy: true,
        pinnedAt: true,
        message: { select: messageSelect },
      },
      orderBy: { pinnedAt: 'desc' },
    });
    return pins.map((pin) => ({ ...pin, message: this.presenter.toDto(pin.message) }));
  }

  // ─────────── 編輯與刪除 ───────────

  async update(userId: string, messageId: string, text: string): Promise<MessageDto> {
    const content = toContent(text);
    const { message, changed, notifications } = await this.prisma.$transaction(async (tx) => {
      const current = await this.lockMessage(tx, messageId);
      const { channel } = await accessIn(tx).assertCanPost(userId, current.channelId);
      if (current.senderId !== userId) throw new ForbiddenException('僅能編輯自己的訊息');
      if (current.content === content) {
        return { message: this.presenter.toDto(current), changed: false, notifications: [] };
      }
      if (!content && current.type === 'text' && current.files.length === 0) throw emptyMessage();
      const updated = await tx.message.update({
        where: { id: messageId },
        data: { content, editedAt: this.clock.now() },
        select: messageSelect,
      });
      const message = this.presenter.toDto(updated);
      return { message, changed: true, notifications: await this.notifier.revise(tx, channel, message) };
    }, LOCKED_TX_OPTIONS);

    if (changed) this.realtime.toChannel(message.channelId, 'messageUpdated', message);
    await this.notifications.deliver(notifications);
    return message;
  }

  /** 自己的，或能管理這個頻道的人。附件與通知一起刪；底下還有回覆就留下空殼。 */
  async delete(userId: string, messageId: string): Promise<MessageDeleted> {
    const { events, wasPinned, objectKeys, lostUnread } = await this.prisma.$transaction(async (tx) => {
      const message = await this.lockMessage(tx, messageId);
      const access = await accessIn(tx).assertCanRead(userId, message.channelId);
      if (message.senderId !== userId && !ChannelAccessService.canManage(access)) {
        throw new ForbiddenException('僅能刪除自己的訊息');
      }
      const deletedAt = this.clock.now();
      await tx.message.update({ where: { id: messageId }, data: { deletedAt } });
      const files = await tx.file.updateManyAndReturn({
        where: { messageId, deletedAt: null },
        data: { deletedAt },
        select: { objectKey: true, url: true },
      });
      const unpinned = await tx.pinnedMessage.deleteMany({ where: { messageId } });
      const lostUnread = await this.notifier.retract(tx, message);
      return {
        lostUnread,
        events: await this.deletionEvents(tx, message),
        wasPinned: unpinned.count > 0,
        // 舊檔沒有 objectKey，路徑從舊網址反推（跟單獨刪檔案時一樣）
        objectKeys: files.flatMap((f) => f.objectKey ?? legacyObjectKey(f.url, this.storage.bucket) ?? []),
      };
    }, LOCKED_TX_OPTIONS);

    const { channelId } = events[0];
    for (const event of events) this.realtime.toChannel(channelId, 'messageDeleted', event);
    if (wasPinned) this.realtime.toChannel(channelId, 'pinUpdated', { channelId, messageId, pinned: false });
    this.removeObjects(objectKeys);
    // 少了未讀通知的人：鈴鐺數字跟著降
    await this.notifications.pushUnreadCount(lostUnread);
    return events[0];
  }

  // ─────────── 表情與釘選 ───────────

  addReaction(userId: string, messageId: string, emoji: string): Promise<MessageReactions> {
    return this.react(messageId, userId, emoji, (tx, data) =>
      tx.messageReaction.createMany({ data, skipDuplicates: true }),
    );
  }

  removeReaction(userId: string, messageId: string, emoji: string): Promise<MessageReactions> {
    return this.react(messageId, userId, emoji, (tx, where) => tx.messageReaction.deleteMany({ where }));
  }

  pin(userId: string, messageId: string): Promise<MessagePin> {
    return this.setPinned(userId, messageId, true);
  }

  unpin(userId: string, messageId: string): Promise<MessagePin> {
    return this.setPinned(userId, messageId, false);
  }

  // ─────────── 轉成任務 ───────────

  /** C-18：把一則訊息轉成 Task。 */
  async convertToTask(userId: string, messageId: string, dto: ConvertMessageToTaskDto) {
    const message = await this.prisma.message.findUnique({ where: { id: messageId } });
    if (!message || message.deletedAt) throw new NotFoundException('訊息不存在');
    const { channel } = await this.access.assertCanPost(userId, message.channelId);

    const project = await this.prisma.project.findUnique({
      where: { id: dto.projectId },
    });
    if (!project || project.deletedAt) {
      throw new NotFoundException('專案不存在');
    }
    if (project.workspaceId !== channel.workspaceId) {
      throw new BadRequestException('專案必須與訊息在同一工作空間');
    }

    const column = await this.prisma.projectColumn.findUnique({
      where: { id: dto.columnId },
    });
    if (!column) throw new NotFoundException('看板欄位不存在');
    if (column.projectId !== dto.projectId) {
      throw new BadRequestException('看板欄位不屬於指定專案');
    }

    if (dto.assigneeId) {
      const assignee = await this.prisma.workspaceMember.findUnique({
        where: {
          workspaceId_userId: {
            workspaceId: project.workspaceId,
            userId: dto.assigneeId,
          },
        },
      });
      if (!assignee) throw new BadRequestException('指派對象非此工作空間成員');
    }

    const raw = message.content ?? '';
    const defaultTitle = Array.from(raw.trim()).slice(0, 100).join('') || '（空訊息）';

    return this.prisma.task.create({
      data: {
        projectId: dto.projectId,
        columnId: dto.columnId,
        title: dto.title ?? defaultTitle,
        description: dto.description ?? (raw || undefined),
        priority: dto.priority ?? 'medium',
        dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
        assigneeId: dto.assigneeId,
        sourceMessageId: messageId,
      },
    });
  }

  // ─────────── 內部 ───────────

  private async load(
    where: Prisma.MessageWhereInput,
    orderBy: Prisma.MessageOrderByWithRelationInput[],
    take: number,
  ): Promise<MessageDto[]> {
    const rows = await this.prisma.message.findMany({ where, select: messageSelect, orderBy, take });
    return rows.map((row) => this.presenter.toDto(row));
  }

  /** 這則訊息在頻道主訊息裡的位置；給的是討論串回覆就用它的主訊息。不在這個頻道回 null。 */
  private async positionOf(channelId: string, messageId: string): Promise<Position | null> {
    const position = { id: true, createdAt: true } as const;
    const message = await this.prisma.message.findFirst({
      where: { id: messageId, channelId },
      select: { ...position, parent: { select: position } },
    });
    return message && (message.parent ?? message);
  }

  /** 鎖住訊息所在的頻道再讀出訊息：改動時沒有人同時在改它，也沒有人同時在回覆它。 */
  private async lockMessage(tx: Db, messageId: string) {
    const where = { id: messageId };
    const found = await tx.message.findUnique({ where, select: { channelId: true } });
    if (!found) throw new NotFoundException('訊息不存在');
    await lockChannels(tx, [found.channelId]);
    const message = await tx.message.findUnique({ where, select: messageSelect });
    if (!message || message.deletedAt) throw new NotFoundException('訊息不存在');
    return message;
  }

  /** 第一個是這則訊息本身；它若是某個空殼的最後一則回覆，空殼也跟著消失。 */
  private async deletionEvents(
    tx: Db,
    message: { id: string; channelId: string; parentId: string | null; _count: { replies: number } },
  ): Promise<MessageDeleted[]> {
    const { id, channelId, parentId } = message;
    if (!parentId) return [{ id, channelId, parentId, tombstone: message._count.replies > 0 }];
    const parentReplyCount = await tx.message.count({ where: { parentId, deletedAt: null } });
    const events: MessageDeleted[] = [{ id, channelId, parentId, tombstone: false, parentReplyCount }];
    if (parentReplyCount === 0) {
      const shell = await tx.message.count({ where: { id: parentId, deletedAt: { not: null } } });
      if (shell > 0) events.push({ id: parentId, channelId, parentId: null, tombstone: false });
    }
    return events;
  }

  /** 物件儲存不在交易裡，訊息刪除成立之後才清；清不掉只是多佔空間，不影響刪除的結果。 */
  private removeObjects(keys: string[]): void {
    for (const key of keys) {
      this.storage
        .remove(key)
        .catch((err: Error) => this.logger.warn(`failed to remove object ${key}: ${err.message}`));
    }
  }

  private async react(
    messageId: string,
    userId: string,
    emoji: string,
    write: (tx: Db, key: { messageId: string; userId: string; emoji: string }) => Promise<{ count: number }>,
  ): Promise<MessageReactions> {
    const symbol = storableText(emoji).trim();
    if (!symbol || symbol.length > MAX_EMOJI_LENGTH) throw new BadRequestException('表情符號格式錯誤');
    const { changed, result } = await this.prisma.$transaction(async (tx) => {
      const { channelId, parentId } = await this.lockMessage(tx, messageId);
      await accessIn(tx).assertCanPost(userId, channelId);
      const { count } = await write(tx, { messageId, userId, emoji: symbol });
      const reactions = await tx.messageReaction.findMany({
        where: { messageId },
        select: reactionSelect,
        orderBy: reactionOrder,
      });
      return { changed: count > 0, result: { messageId, channelId, parentId, reactions } };
    }, LOCKED_TX_OPTIONS);
    if (changed) this.realtime.toChannel(result.channelId, 'reactionUpdated', result);
    return result;
  }

  private async setPinned(userId: string, messageId: string, pinned: boolean): Promise<MessagePin> {
    const { changed, channelId } = await this.prisma.$transaction(async (tx) => {
      const { channelId } = await this.lockMessage(tx, messageId);
      await accessIn(tx).assertCanPost(userId, channelId);
      const { count } = pinned
        ? await tx.pinnedMessage.createMany({
            data: { channelId, messageId, pinnedBy: userId, pinnedAt: this.clock.now() },
            skipDuplicates: true,
          })
        : await tx.pinnedMessage.deleteMany({ where: { messageId } });
      return { changed: count > 0, channelId };
    }, LOCKED_TX_OPTIONS);
    const result = { channelId, messageId, pinned };
    if (changed) this.realtime.toChannel(channelId, 'pinUpdated', result);
    return result;
  }
}
