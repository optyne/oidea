import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Clock } from '../common/clock';
import { PrismaService } from '../common/prisma.service';
import { UrlSigner } from '../storage/url-signer';
import { convertLegacyCanvas } from './legacy-canvas';
import { PageChannel, PageRooms, PageRoomsOptions } from './page-rooms';
import { MergeResult, Scene } from './scene';
import { thumbnailUrlOf } from './thumbnail-url';
import { WhiteboardAssetsService } from './whiteboard-assets.service';
import { WhiteboardService } from './whiteboard.service';

export type PageFormat = 'pencilkit' | 'excalidraw';
const PAGE_FORMATS = new Set<string>(['pencilkit', 'excalidraw']);

/** 測試用：縮短存檔與檢查的間隔。正式環境不提供，用 PAGE_ROOM_DEFAULTS。 */
export abstract class WhiteboardRoomsConfig implements PageRoomsOptions {
  saveDelayMs?: number;
  saveMaxDelayMs?: number;
  retryMaxDelayMs?: number;
  accessCheckMs?: number;
}

/**
 * 白板的「頁」。
 * - `excalidraw`：多人畫布。內容由 `PageRooms` 保管，REST 與 socket 都走它，逐元素合併。
 * - `pencilkit`：iPad 原生筆跡（PKDrawing 的 bytes，後端不解析），整份覆寫；其他裝置只看縮圖。
 */
@Injectable()
export class WhiteboardPagesService implements OnModuleDestroy {
  private readonly logger = new Logger(WhiteboardPagesService.name);

  /** 把訊息送給正在看某一頁的人；由閘道在啟動時接上。 */
  channel: PageChannel = { send: () => undefined, evict: () => undefined };
  /** 正在編輯的多人畫布，整個後端只有這一份。 */
  readonly rooms: PageRooms;

  constructor(
    private readonly prisma: PrismaService,
    private readonly boards: WhiteboardService,
    private readonly assets: WhiteboardAssetsService,
    private readonly signer: UrlSigner,
    clock: Clock,
    @Optional() config?: WhiteboardRoomsConfig,
  ) {
    this.rooms = new PageRooms(prisma, clock, () => this.channel, config);
  }

  /** 正常關機：Nest 會先跑這裡，最後才關資料庫連線（PrismaModule 是全域模組）。 */
  async onModuleDestroy(): Promise<void> {
    await this.rooms.close();
  }

  /** 一條連線開始看一頁。閘道要先用 `assertAccess` 檢查過這個人看得到這個白板。 */
  async join(boardId: string, pageId: string, userId: string, socketId: string, attach: () => boolean) {
    const { displayName } = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { displayName: true },
    });
    return this.rooms.join(boardId, pageId, { socketId, userId, displayName }, attach);
  }

  /** 頁面清單。白板還沒有頁就補第一頁，所以打開任何白板都有地方可以畫。 */
  async listPages(userId: string, boardId: string) {
    await this.boards.assertAccess(userId, boardId);
    await this.ensurePages(boardId);
    const pages = await this.prisma.whiteboardPage.findMany({
      where: { whiteboardId: boardId, deletedAt: null },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, position: true, format: true, thumbnailAt: true, thumbnailId: true, updatedAt: true },
    });
    return pages.map((page) => ({
      id: page.id,
      position: page.position,
      format: page.format,
      updatedAt: page.updatedAt,
      thumbnailUrl: thumbnailUrlOf(this.signer, boardId, page),
    }));
  }

  /** `drawing` 是 base64：pencilkit 是筆跡 bytes，excalidraw 是場景 JSON（記憶體裡最新的內容）。 */
  async getPage(userId: string, boardId: string, pageId: string) {
    await this.boards.assertAccess(userId, boardId);
    const { id, position, format } = await this.livePage(boardId, pageId);
    if (format === 'excalidraw') {
      const elements = await this.rooms.read(boardId, pageId);
      const scene = elements.length > 0 ? { type: 'excalidraw', version: 2, elements } : null;
      return { id, position, format, drawing: scene && Buffer.from(JSON.stringify(scene)).toString('base64') };
    }
    const { drawing } = await this.prisma.whiteboardPage.findUniqueOrThrow({
      where: { id: pageId },
      select: { drawing: true },
    });
    return { id, position, format, drawing: drawing && Buffer.from(drawing).toString('base64') };
  }

  async createPage(userId: string, boardId: string, format: string = 'pencilkit') {
    if (!PAGE_FORMATS.has(format)) {
      throw new BadRequestException(`format 必須是 ${[...PAGE_FORMATS].join(' | ')}`);
    }
    await this.boards.assertAccess(userId, boardId);
    return this.lockBoard(boardId, (tx) => this.appendPage(tx, boardId, { format }));
  }

  /**
   * 存一頁。excalidraw 是合併：不會蓋掉別人剛畫的，同時轉給正在看的人；pencilkit 是整份覆寫。
   * 兩種都可以順便帶縮圖；縮圖存失敗不影響內容。
   */
  async savePage(
    userId: string,
    boardId: string,
    pageId: string,
    body: { drawing?: unknown; elements?: unknown; thumbnail?: unknown },
  ) {
    await this.boards.assertAccess(userId, boardId);
    const { format } = await this.livePage(boardId, pageId);
    let merged: MergeResult | null = null;
    if (format === 'excalidraw') {
      merged = await this.rooms.mergeAndSave(boardId, pageId, elementsOf(body));
    } else {
      if (typeof body.drawing !== 'string' || !body.drawing) throw new BadRequestException('drawing 必填');
      await this.prisma.whiteboardPage.update({
        where: { id: pageId },
        data: { drawing: Buffer.from(body.drawing, 'base64') },
      });
      await this.prisma.whiteboard.update({ where: { id: boardId }, data: { updatedAt: new Date() } });
    }
    if (body.thumbnail) {
      await this.assets.saveThumbnail(userId, boardId, pageId, body.thumbnail).catch((err: Error) => {
        this.logger.warn(`縮圖存檔失敗（頁 ${pageId}），內容已存：${err.message}`);
      });
    }
    const saved = await this.prisma.whiteboardPage.findUniqueOrThrow({
      where: { id: pageId },
      select: { id: true, updatedAt: true },
    });
    return merged ? { ...saved, rejected: merged.newer, refused: merged.refused } : saved;
  }

  async reorderPages(userId: string, boardId: string, orderedIds: string[]) {
    await this.boards.assertAccess(userId, boardId);
    return this.lockBoard(boardId, async (tx) => {
      const live = await tx.whiteboardPage.findMany({
        where: { whiteboardId: boardId, deletedAt: null },
        select: { id: true },
      });
      const liveIds = new Set(live.map((p) => p.id));
      const samePages =
        orderedIds.length === liveIds.size &&
        new Set(orderedIds).size === orderedIds.length &&
        orderedIds.every((id) => liveIds.has(id));
      if (!samePages) throw new NotFoundException('orderedIds 與現存頁面不一致');
      for (const [position, id] of orderedIds.entries()) {
        await tx.whiteboardPage.update({ where: { id }, data: { position } });
      }
      return { count: orderedIds.length };
    });
  }

  async deletePage(userId: string, boardId: string, pageId: string) {
    await this.boards.assertAccess(userId, boardId);
    await this.livePage(boardId, pageId);
    await this.prisma.whiteboardPage.update({ where: { id: pageId }, data: { deletedAt: new Date() } });
    await this.rooms.remove(pageId);
    return { id: pageId };
  }

  /** 刪除整個白板（軟刪除），並請出正在看任何一頁的人。 */
  async deleteBoard(userId: string, boardId: string) {
    const deleted = await this.boards.delete(userId, boardId);
    const pages = await this.prisma.whiteboardPage.findMany({
      where: { whiteboardId: boardId },
      select: { id: true },
    });
    await Promise.all(pages.map((page) => this.rooms.remove(page.id)));
    return deleted;
  }

  // ── 內部 ────────────────────────────────────────────────────

  private async livePage(boardId: string, pageId: string) {
    const page = await this.prisma.whiteboardPage.findUnique({
      where: { id: pageId },
      select: { id: true, whiteboardId: true, position: true, format: true, deletedAt: true },
    });
    if (!page || page.deletedAt || page.whiteboardId !== boardId) throw new NotFoundException('頁面不存在');
    return page;
  }

  /** 鎖住白板那一列再改它的頁面清單：兩個人同時打開、同時加頁時，不會各建一頁或撞同一個位置。 */
  private lockBoard<T>(boardId: string, job: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM whiteboards WHERE id = ${boardId} FOR UPDATE`;
        return job(tx);
      },
      { maxWait: 10_000, timeout: 20_000 },
    );
  }

  private async appendPage(
    tx: Prisma.TransactionClient,
    boardId: string,
    data: { format: string; drawing?: Buffer<ArrayBuffer> },
  ) {
    const last = await tx.whiteboardPage.aggregate({
      where: { whiteboardId: boardId, deletedAt: null },
      _max: { position: true },
    });
    return tx.whiteboardPage.create({
      data: { whiteboardId: boardId, position: (last._max.position ?? -1) + 1, ...data },
      select: { id: true, position: true, format: true },
    });
  }

  /** 舊畫布的內容還沒轉就轉成一頁；轉完還是沒有頁就建一頁空白的。 */
  private async ensurePages(boardId: string): Promise<void> {
    if (!(await this.needsPages(this.prisma, boardId))) return;
    await this.lockBoard(boardId, async (tx) => {
      if (!(await this.needsPages(tx, boardId))) return; // 同時打開的另一個人已經處理好了
      const { data, updatedAt } = await tx.whiteboard.findUniqueOrThrow({
        where: { id: boardId },
        select: { data: true, updatedAt: true },
      });
      const legacy = (data ?? {}) as Prisma.JsonObject;
      if (Array.isArray(legacy.canvasItems) && !legacy.canvasConvertedAt) {
        const scene = new Scene();
        const { refused } = scene.merge(convertLegacyCanvas(legacy.canvasItems), Date.now());
        if (refused.length > 0) this.logger.warn(`白板 ${boardId} 有 ${refused.length} 個舊元素轉不過來，原始資料仍保留`);
        if (scene.size > 0) {
          await this.appendPage(tx, boardId, { format: 'excalidraw', drawing: scene.serialize() });
        }
        await tx.whiteboard.update({
          where: { id: boardId },
          // 原始資料留著；更新時間維持原本的，打開來看不算修改
          data: { data: { ...legacy, canvasConvertedAt: new Date().toISOString() }, updatedAt },
        });
      }
      const pages = await tx.whiteboardPage.count({ where: { whiteboardId: boardId, deletedAt: null } });
      if (pages === 0) await this.appendPage(tx, boardId, { format: 'excalidraw' });
    });
  }

  private async needsPages(db: Prisma.TransactionClient, boardId: string): Promise<boolean> {
    const [row] = await db.$queryRaw<{ needed: boolean }[]>`
      SELECT (
        NOT EXISTS (SELECT 1 FROM whiteboard_pages p WHERE p."whiteboardId" = b.id AND p."deletedAt" IS NULL)
        OR (COALESCE(jsonb_typeof(b.data -> 'canvasItems'), '') = 'array' AND NOT (b.data ? 'canvasConvertedAt'))
      ) AS needed
      FROM whiteboards b WHERE b.id = ${boardId}`;
    return row?.needed ?? false;
  }
}

/** PUT 可以直接給 `elements`，也收舊格式：`drawing` 是場景 JSON 的 base64。 */
function elementsOf(body: { drawing?: unknown; elements?: unknown }): unknown[] {
  if (Array.isArray(body.elements)) return body.elements;
  if (typeof body.drawing === 'string') {
    try {
      const scene = JSON.parse(Buffer.from(body.drawing, 'base64').toString('utf8')) as { elements?: unknown };
      if (Array.isArray(scene?.elements)) return scene.elements;
    } catch {
      // 落到下面回 400
    }
  }
  throw new BadRequestException('需要 elements 陣列，或 drawing（場景 JSON 的 base64）');
}
