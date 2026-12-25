import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { Clock } from '../common/clock';
import { MergeResult, Scene } from './scene';
import { SceneElement } from './scene-element';

export interface Collaborator {
  socketId: string;
  userId: string;
  displayName: string;
}

/** 閘道提供的傳送方法。 */
export interface PageChannel {
  /** 送給正在看這一頁的所有人，可以排除一條連線。 */
  send(pageId: string, event: string, payload: object, exceptSocketId?: string): void;
  /** 通知一條連線這一頁不能再看了，並把它移出這一頁。 */
  evict(pageId: string, socketId: string): void;
}

export interface PageRoomsOptions {
  /** 停手多久後寫進資料庫。 */
  saveDelayMs?: number;
  /** 一直有人在畫時，最久多久一定寫一次。 */
  saveMaxDelayMs?: number;
  /** 寫入失敗後重試的最長間隔。 */
  retryMaxDelayMs?: number;
  /** 多久檢查一次正在看的人是不是還在工作空間裡。 */
  accessCheckMs?: number;
}

export const PAGE_ROOM_DEFAULTS: Required<PageRoomsOptions> = {
  saveDelayMs: 2000,
  saveMaxDelayMs: 10_000,
  retryMaxDelayMs: 30_000,
  accessCheckMs: 5000,
};

interface Room {
  readonly pageId: string;
  readonly boardId: string;
  readonly workspaceId: string;
  readonly scene: Scene;
  /** 正在看這一頁的連線（socket id → 人）。 */
  readonly members: Map<string, Collaborator>;
  /** 第幾次改動；`savedChange` 是已經寫進資料庫到第幾次。 */
  change: number;
  savedChange: number;
  /** 最早一筆還沒寫的改動是什麼時候。 */
  dirtySince: number | null;
  timer: NodeJS.Timeout | null;
  saving: Promise<boolean> | null;
  failures: number;
  /** 上次讀或寫時，資料庫那一列的更新時間；不一樣就表示別的程序寫過。 */
  rowUpdatedAt: number;
  removed: boolean;
}

interface Entry {
  readonly loading: Promise<Room>;
  /** 載入完成後才有。 */
  room: Room | null;
  /** 正在使用這個房間的工作數；大於 0 就不能從記憶體移除。 */
  holds: number;
}

/**
 * 正在編輯的 Excalidraw 頁面，記憶體裡只有這一份：REST 與 socket 的讀寫都走這裡。
 *
 * - 第一次用到才從資料庫載入，同時很多人進來也只讀一次。
 * - 有改動後 2 秒內寫進資料庫、最久 10 秒；最後一個人離開、後端關機時立刻寫。
 * - 寫失敗就留在記憶體裡一直重試，沒寫完不會從記憶體移除。
 * - 寫入時鎖住那一列，資料庫如果有別人寫過（例如更新版本時新舊程序短暫並存）就先合併再寫。
 */
export class PageRooms {
  private readonly logger = new Logger(PageRooms.name);
  private readonly entries = new Map<string, Entry>();
  private readonly options: Required<PageRoomsOptions>;
  private accessTimer: NodeJS.Timeout | null = null;
  private closing = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly channel: () => PageChannel,
    options: PageRoomsOptions = {},
  ) {
    this.options = { ...PAGE_ROOM_DEFAULTS, ...options };
  }

  /** 目前留在記憶體裡的頁數。 */
  get size(): number {
    return this.entries.size;
  }

  /**
   * 加入一頁，回傳目前內容與在線名單。`attach` 在取內容的同一刻把連線接上廣播，
   * 所以不會漏掉「拿到內容之後、開始收更新之前」的改動；回 false 表示連線在等待期間斷了。
   */
  async join(
    boardId: string,
    pageId: string,
    member: Collaborator,
    attach: () => boolean,
  ): Promise<{ elements: SceneElement[]; collaborators: Collaborator[] }> {
    return this.use(boardId, pageId, (room) => {
      this.assertOpen(room);
      if (!attach()) throw new BadRequestException('連線已中斷');
      room.members.set(member.socketId, member);
      this.startAccessCheck();
      this.announceMembers(room, member.socketId);
      return { elements: room.scene.snapshot(), collaborators: [...room.members.values()] };
    });
  }

  leave(pageId: string, socketId: string): void {
    const entry = this.entries.get(pageId);
    if (!entry?.room?.members.delete(socketId)) return;
    this.announceMembers(entry.room);
    this.settle(entry);
  }

  member(pageId: string, socketId: string): Collaborator | undefined {
    return this.entries.get(pageId)?.room?.members.get(socketId);
  }

  /**
   * 已加入的連線送來的改動。`authorize` 每次都重新確認身分。
   * 等待確認時這個人可能剛好關掉視窗：收到當下還在頁面裡的改動照樣要收，不然最後一筆會掉。
   */
  async update(
    pageId: string,
    socketId: string,
    elements: readonly unknown[],
    authorize: (workspaceId: string) => Promise<unknown>,
  ): Promise<MergeResult> {
    const room = this.entries.get(pageId)?.room;
    if (!room?.members.has(socketId)) throw new ForbiddenException('尚未加入這一頁');
    return this.use(room.boardId, pageId, async () => {
      await authorize(room.workspaceId);
      return this.merge(room, elements, socketId);
    });
  }

  /** REST 用：合併並等到寫進資料庫才回來。 */
  async mergeAndSave(boardId: string, pageId: string, elements: readonly unknown[]): Promise<MergeResult> {
    return this.use(boardId, pageId, async (room) => {
      const result = this.merge(room, elements);
      if (!(await this.saveAll(room))) {
        throw new ServiceUnavailableException('內容已收到，但暫時寫不進資料庫，請稍後再試');
      }
      return result;
    });
  }

  /** 記憶體裡最新的內容（含刪除標記）。 */
  async read(boardId: string, pageId: string): Promise<SceneElement[]> {
    return this.use(boardId, pageId, (room) => room.scene.snapshot());
  }

  /**
   * 頁面被刪除：請出正在看的人、之後的改動一律拒絕。
   * 還沒寫的內容照樣寫進去：刪除是軟刪除，之後還救得回來。
   */
  async remove(pageId: string): Promise<void> {
    const entry = this.entries.get(pageId);
    if (!entry) return;
    const room = await entry.loading.catch(() => null);
    if (!room) return;
    room.removed = true;
    for (const socketId of [...room.members.keys()]) this.expel(room, socketId);
    this.settle(entry);
  }

  /** 停止接受改動，並把所有還沒寫的內容寫進資料庫。 */
  async close(): Promise<void> {
    this.closing = true;
    this.stopAccessCheck();
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        const room = await entry.loading.catch(() => null);
        if (!room) return;
        for (let attempt = 1; !(await this.saveAll(room)); attempt++) {
          if (attempt === 3) {
            this.logger.error(`關機前寫不進資料庫，頁面 ${room.pageId} 最後的改動可能遺失`);
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
        }
        this.cancelTimer(room);
      }),
    );
  }

  /** 請出已經不在工作空間裡的人（每 5 秒一次）；他們的下一筆改動本來就會被擋，這裡是讓他們也收不到新內容。 */
  async checkAccess(): Promise<void> {
    for (const { room } of [...this.entries.values()]) {
      if (!room || room.members.size === 0) continue;
      const userIds = [...new Set([...room.members.values()].map((m) => m.userId))];
      const rows = await this.prisma.workspaceMember.findMany({
        where: { workspaceId: room.workspaceId, userId: { in: userIds } },
        select: { userId: true },
      });
      const lost = new Set(userIds);
      for (const row of rows) lost.delete(row.userId);
      const expelled = [...room.members.values()].filter((m) => lost.has(m.userId));
      for (const member of expelled) this.expel(room, member.socketId);
      if (expelled.length > 0) {
        this.announceMembers(room);
        const entry = this.entries.get(room.pageId);
        if (entry) this.settle(entry);
      }
    }
  }

  // ── 房間的生命週期 ──────────────────────────────────────────

  /** 在房間還留在記憶體的期間做一件事；不在記憶體就先載入。 */
  private async use<T>(boardId: string, pageId: string, job: (room: Room) => T | Promise<T>): Promise<T> {
    let entry = this.entries.get(pageId);
    if (!entry) {
      // 載入中的 promise 立刻放進表裡，後面同時進來的人等同一個，資料庫只讀一次
      entry = { loading: this.load(pageId), room: null, holds: 0 };
      this.entries.set(pageId, entry);
    }
    entry.holds++;
    try {
      const room = await entry.loading;
      entry.room = room;
      if (room.removed || room.boardId !== boardId) throw new NotFoundException('頁面不存在');
      return await job(room);
    } finally {
      entry.holds--;
      this.settle(entry, pageId);
    }
  }

  private async load(pageId: string): Promise<Room> {
    const page = await this.prisma.whiteboardPage.findUnique({
      where: { id: pageId },
      select: {
        whiteboardId: true,
        format: true,
        drawing: true,
        updatedAt: true,
        deletedAt: true,
        whiteboard: { select: { workspaceId: true, deletedAt: true } },
      },
    });
    if (!page || page.deletedAt || page.whiteboard.deletedAt) throw new NotFoundException('頁面不存在');
    if (page.format !== 'excalidraw') throw new BadRequestException('這一頁不是多人畫布');
    const now = this.clock.now().getTime();
    const scene = Scene.parse(page.drawing, now);
    scene.purge(now);
    return {
      pageId,
      boardId: page.whiteboardId,
      workspaceId: page.whiteboard.workspaceId,
      scene,
      members: new Map(),
      change: 0,
      savedChange: 0,
      dirtySince: null,
      timer: null,
      saving: null,
      failures: 0,
      rowUpdatedAt: page.updatedAt.getTime(),
      removed: false,
    };
  }

  /** 沒人在看也沒人在用時：把剩下的寫完，再從記憶體移除。寫不進去就留著繼續重試。 */
  private settle(entry: Entry, pageId = entry.room?.pageId): void {
    if (entry.holds > 0 || !pageId || this.entries.get(pageId) !== entry) return;
    const { room } = entry;
    if (!room) {
      this.entries.delete(pageId); // 載入失敗，下一個人重新載入
      return;
    }
    if (room.members.size > 0) return;
    if (room.change === room.savedChange) {
      this.cancelTimer(room);
      this.entries.delete(pageId);
      return;
    }
    void this.saveAll(room).then((saved) => {
      if (saved) this.settle(entry);
    });
  }

  private assertOpen(room: Room): void {
    if (this.closing) throw new ServiceUnavailableException('後端正在重新啟動，請稍後再試');
    if (room.removed) throw new NotFoundException('頁面不存在');
  }

  private merge(room: Room, elements: readonly unknown[], fromSocketId?: string): MergeResult {
    this.assertOpen(room);
    const result = room.scene.merge(elements, this.clock.now().getTime());
    if (result.accepted.length > 0) {
      room.change++;
      this.schedule(room);
      this.channel().send(
        room.pageId,
        'pageUpdate',
        { pageId: room.pageId, elements: result.accepted },
        fromSocketId,
      );
    }
    return result;
  }

  private announceMembers(room: Room, exceptSocketId?: string): void {
    this.channel().send(
      room.pageId,
      'pageCollaborators',
      { pageId: room.pageId, collaborators: [...room.members.values()] },
      exceptSocketId,
    );
  }

  private expel(room: Room, socketId: string): void {
    room.members.delete(socketId);
    this.channel().evict(room.pageId, socketId);
  }

  // ── 寫進資料庫 ──────────────────────────────────────────────

  private schedule(room: Room): void {
    const { saveDelayMs, saveMaxDelayMs, retryMaxDelayMs } = this.options;
    const now = this.clock.now().getTime();
    room.dirtySince ??= now;
    let delay: number;
    if (room.failures > 0) {
      if (room.timer) return; // 已經排了重試，新的改動不往後延也不提前
      delay = Math.min(saveDelayMs * 2 ** (room.failures - 1), retryMaxDelayMs);
    } else {
      delay = Math.max(0, Math.min(saveDelayMs, room.dirtySince + saveMaxDelayMs - now));
    }
    this.cancelTimer(room);
    room.timer = setTimeout(() => {
      room.timer = null;
      void this.saveOnce(room).then((saved) => {
        const entry = this.entries.get(room.pageId);
        if (saved && entry) this.settle(entry);
      });
    }, delay);
    room.timer.unref();
  }

  private cancelTimer(room: Room): void {
    if (room.timer) clearTimeout(room.timer);
    room.timer = null;
  }

  /** 寫到完全沒有未存的改動為止（寫的途中又有新的就再寫一次）。寫不進去回 false，之後自動重試。 */
  private async saveAll(room: Room): Promise<boolean> {
    while (room.change !== room.savedChange) {
      if (!(await this.saveOnce(room))) return false;
    }
    return true;
  }

  /** 寫一次目前的內容。同一頁同時只有一個寫入在跑，後來的人等同一個。 */
  private saveOnce(room: Room): Promise<boolean> {
    room.saving ??= this.write(room).finally(() => {
      room.saving = null;
    });
    return room.saving;
  }

  private async write(room: Room): Promise<boolean> {
    if (room.change === room.savedChange) return true;
    this.cancelTimer(room);
    const now = this.clock.now().getTime();
    room.scene.purge(now);
    const { dirtySince } = room;
    let writing = room.change;
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const [row] = await tx.$queryRaw<{ updatedAt: Date }[]>`
            SELECT "updatedAt" FROM whiteboard_pages WHERE id = ${room.pageId} FOR UPDATE`;
          if (!row) {
            room.removed = true; // 整個工作空間被刪掉了，沒有地方可以寫
            return;
          }
          if (row.updatedAt.getTime() !== room.rowUpdatedAt) {
            const { drawing } = await tx.whiteboardPage.findUniqueOrThrow({
              where: { id: room.pageId },
              select: { drawing: true },
            });
            this.absorb(room, drawing, now);
          }
          // 從這裡到組出內容之間沒有等待，之後才進來的改動算下一次
          writing = room.change;
          room.dirtySince = null;
          const saved = await tx.whiteboardPage.update({
            where: { id: room.pageId },
            data: { drawing: room.scene.serialize() },
            select: { updatedAt: true },
          });
          room.rowUpdatedAt = saved.updatedAt.getTime();
        },
        { maxWait: 10_000, timeout: 20_000 },
      );
      // 列表上的更新時間。放在交易外面：同時鎖頁面與白板，會跟「先鎖白板再改頁面」的操作互相卡死
      await this.prisma.whiteboard.updateMany({
        where: { id: room.boardId },
        data: { updatedAt: new Date(room.rowUpdatedAt) },
      });
    } catch (err) {
      room.failures++;
      room.dirtySince = dirtySince;
      this.logger.warn(`白板頁面 ${room.pageId} 寫入失敗（第 ${room.failures} 次），稍後重試：${(err as Error).message}`);
      this.cancelTimer(room);
      if (!this.closing) this.schedule(room);
      return false;
    }
    room.savedChange = writing;
    room.failures = 0;
    if (room.change !== room.savedChange) this.schedule(room);
    return true;
  }

  /** 資料庫裡有別的程序寫的內容：合併進來，並轉給正在看的人。 */
  private absorb(room: Room, drawing: Uint8Array | null, now: number): void {
    const { accepted } = room.scene.merge(Scene.parse(drawing, now).snapshot(), now);
    if (accepted.length > 0) {
      this.channel().send(room.pageId, 'pageUpdate', { pageId: room.pageId, elements: accepted });
    }
  }

  // ── 定期檢查成員資格 ────────────────────────────────────────

  private startAccessCheck(): void {
    if (this.accessTimer || this.closing) return;
    let running = false;
    this.accessTimer = setInterval(() => {
      if (this.entries.size === 0) return this.stopAccessCheck();
      if (running) return;
      running = true;
      this.checkAccess()
        .catch((err: Error) => this.logger.warn(`檢查白板成員資格失敗：${err.message}`))
        .finally(() => {
          running = false;
        });
    }, this.options.accessCheckMs);
    this.accessTimer.unref();
  }

  private stopAccessCheck(): void {
    if (this.accessTimer) clearInterval(this.accessTimer);
    this.accessTimer = null;
  }
}
