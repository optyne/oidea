import { Injectable, Logger } from '@nestjs/common';
import type { Server, Socket } from 'socket.io';
import { SocketRegistry } from '../auth/socket-registry';
import { PrismaService } from '../common/prisma.service';
import { ChannelEvents, UserEvents, channelRoom, userRoom, workspaceRoom } from './events';
import { PresenceService } from './presence.service';

/** 照資料庫現在的狀態，這個人應該在哪些房間。 */
interface Placement {
  displayName: string;
  workspaceIds: string[];
  channelIds: string[];
}

/**
 * 即時事件的唯一出口，也是 socket 房間的唯一管理者；業務程式只呼叫這裡，不直接碰 socket.io。
 * 事件一律在資料庫交易成功之後才送。
 *
 * 誰在哪個房間由伺服器照資料庫決定，不是客戶端要求的：
 * - 加入（進頻道、進工作空間）：commit 之後 `await sync(...)`。
 * - 移出：commit 之後呼叫 `evictFrom…`／`closeChannel`，當下就生效；正在進行的 `sync` 會作廢重讀，
 *   所以不會有「剛移出，又被稍早的查詢結果加回去」的空檔。
 *
 * 後端只有一個程序，所以只處理本程序的連線。
 */
@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);
  private server: Server | null = null;
  /** 已經連上、還沒進任何房間的連線（見 `admit`）。 */
  private readonly arriving = new Map<string, Set<Socket>>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly queued = new Map<string, Promise<void>>();
  /** 正在算房間、途中被移出某處的人：這次讀到的結果不能用。 */
  private readonly stale = new Set<string>();
  /** 對哪些工作空間宣布過這個人上線。 */
  private readonly announced = new Map<string, Set<string>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: SocketRegistry,
    presence: PresenceService,
  ) {
    presence.onOffline((userId) => this.announce(userId, []));
  }

  bind(server: Server): void {
    this.server = server;
  }

  // ─────────── 送事件 ───────────

  toChannel<E extends keyof ChannelEvents>(channelId: string, event: E, payload: ChannelEvents[E]): void {
    this.server?.to(channelRoom(channelId)).emit(event, payload);
  }

  toUser<E extends keyof UserEvents>(userId: string, event: E, payload: UserEvents[E]): void {
    this.server?.to(userRoom(userId)).emit(event, payload);
  }

  /** 這個人現在有沒有連線；沒有就不必為了送事件去算內容。 */
  isConnected(userId: string): boolean {
    return this.registry.count(userId) > 0;
  }

  // ─────────── 房間 ───────────

  /**
   * 新連線：算好房間、一次全部加入，緊接著送 `ready`。
   * 在這之前這條連線收不到任何事件，所以 `ready` 一定是第一個；之後的事件不會漏。
   */
  async admit(client: Socket): Promise<void> {
    const userId: string = client.data.userId;
    const waiting = this.arriving.get(userId) ?? new Set<Socket>();
    this.arriving.set(userId, waiting.add(client));
    try {
      await this.syncOne(userId);
    } finally {
      waiting.delete(client);
      if (waiting.size === 0 && this.arriving.get(userId) === waiting) this.arriving.delete(userId);
    }
  }

  /**
   * 照資料庫現在的狀態調整這些人的房間。完成時一定反映了呼叫前已經 commit 的變更；沒連線的人略過。
   * 變更已經寫進資料庫了，所以這裡失敗只記 log，不讓呼叫者的請求失敗（重連時會重算）。
   */
  async sync(userIds: Iterable<string>): Promise<void> {
    await Promise.all(
      [...new Set(userIds)].map((userId) =>
        this.syncOne(userId).catch((err: Error) =>
          this.logger.error(`room sync failed for user ${userId}: ${err.message}`),
        ),
      ),
    );
  }

  /** commit 之後呼叫：這個人的全部連線立刻離開頻道。 */
  evictFromChannel(userId: string, channelId: string): void {
    if (this.running.has(userId)) this.stale.add(userId);
    this.server?.in(userRoom(userId)).socketsLeave(channelRoom(channelId));
  }

  /** commit 之後呼叫：這個人的全部連線立刻離開工作空間與裡面的頻道。 */
  evictFromWorkspace(userId: string, workspaceId: string, channelIds: string[]): void {
    if (this.running.has(userId)) this.stale.add(userId);
    this.server?.in(userRoom(userId)).socketsLeave([workspaceRoom(workspaceId), ...channelIds.map(channelRoom)]);
    const rest = this.announced.get(userId);
    if (rest?.has(workspaceId)) this.announce(userId, [...rest].filter((id) => id !== workspaceId));
  }

  /** 頻道刪除、commit 之後呼叫：所有人立刻離開。 */
  closeChannel(channelId: string): void {
    for (const userId of this.running.keys()) this.stale.add(userId);
    this.server?.in(channelRoom(channelId)).socketsLeave(channelRoom(channelId));
  }

  // ─────────── 內部 ───────────

  /** 同一個人的調整排隊做；還沒開始的那一次大家共用。 */
  private syncOne(userId: string): Promise<void> {
    if (!this.isConnected(userId)) return Promise.resolve();
    const queued = this.queued.get(userId);
    if (queued) return queued;
    const running = this.running.get(userId);
    if (!running) return this.start(userId);
    // 正在跑的那次可能已經讀完資料庫，看不到呼叫者剛寫入的變更，所以要再跑一次
    const next = running
      .catch(() => undefined)
      .then(() => {
        this.queued.delete(userId);
        return this.start(userId);
      });
    this.queued.set(userId, next);
    return next;
  }

  private start(userId: string): Promise<void> {
    const run = this.reconcile(userId).finally(() => this.running.delete(userId));
    this.running.set(userId, run);
    return run;
  }

  private async reconcile(userId: string): Promise<void> {
    let placement: Placement;
    let newcomers: Socket[];
    do {
      this.stale.delete(userId);
      // 讀資料庫之前就在等的連線，才能憑這次的結果送 `ready`；途中才到的留給下一次，
      // 否則會漏掉它連上之前那一刻才加入的頻道
      newcomers = [...(this.arriving.get(userId) ?? [])];
      placement = await this.loadPlacement(userId);
    } while (this.stale.has(userId));
    // 讀資料庫的時候可能已經全部斷線
    if (this.isConnected(userId)) this.place(userId, placement, newcomers);
  }

  private async loadPlacement(userId: string): Promise<Placement> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        displayName: true,
        workspaceMembers: { select: { workspaceId: true } },
        // 跟 ChannelAccessService 一樣要求仍是工作空間成員：被移出的人，channel_members 的列還在
        channelMembers: {
          where: { channel: { deletedAt: null, workspace: { members: { some: { userId } } } } },
          select: { channelId: true },
        },
      },
    });
    return {
      displayName: user?.displayName ?? '',
      workspaceIds: user?.workspaceMembers.map((m) => m.workspaceId) ?? [],
      channelIds: user?.channelMembers.map((m) => m.channelId) ?? [],
    };
  }

  private place(userId: string, placement: Placement, newcomers: Socket[]): void {
    const rooms = [
      userRoom(userId),
      ...placement.workspaceIds.map(workspaceRoom),
      ...placement.channelIds.map(channelRoom),
    ];
    const wanted = new Set(rooms);
    for (const socket of this.socketsOf(userId)) {
      for (const room of [...socket.rooms]) {
        if (room !== socket.id && !wanted.has(room)) socket.leave(room);
      }
      socket.join(rooms);
    }
    for (const socket of newcomers) {
      this.arriving.get(userId)?.delete(socket);
      socket.data.displayName = placement.displayName;
      socket.join(rooms);
      socket.emit('ready', { userId });
    }
    this.announce(userId, placement.workspaceIds);
  }

  private socketsOf(userId: string): Socket[] {
    const namespace = this.server?.sockets;
    const ids = namespace?.adapter.rooms.get(userRoom(userId)) ?? [];
    return [...ids].flatMap((id) => namespace?.sockets.get(id) ?? []);
  }

  /** 把「這個人在哪些工作空間顯示上線」改成 `workspaceIds`，只對有變的工作空間送 `presence`。 */
  private announce(userId: string, workspaceIds: string[]): void {
    const before = this.announced.get(userId) ?? new Set<string>();
    const after = new Set(workspaceIds);
    const tell = (workspaceId: string, online: boolean) =>
      this.server?.to(workspaceRoom(workspaceId)).emit('presence', { userId, online });
    for (const id of after) if (!before.has(id)) tell(id, true);
    for (const id of before) if (!after.has(id)) tell(id, false);
    if (after.size > 0) this.announced.set(userId, after);
    else this.announced.delete(userId);
  }
}
