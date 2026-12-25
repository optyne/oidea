import { type Socket, io } from 'socket.io-client';
import type { Element } from './elements';
import type { PushResult } from './page_sync';

export interface Person {
  socketId: string;
  userId: string;
  displayName: string;
}

/** 自己的游標與選取。 */
export interface Cursor {
  pointer: { x: number; y: number; tool: 'pointer' | 'laser' };
  button: 'up' | 'down';
  selectedElementIds: Readonly<Record<string, true>>;
}

export interface PageConnectionOptions {
  /** 後端的網址（不含路徑）。 */
  origin: string;
  boardId: string;
  pageId: string;
  /** 目前有效的 access token；每次連線都會重新要一次。 */
  token(): Promise<string>;
  /** `awayMs`：上一次跟伺服器說上話到現在多久；第一次加入是 0。 */
  onJoined(page: { elements: Element[]; collaborators: Person[]; awayMs: number }): void;
  onLost(): void;
  onUpdate(elements: Element[]): void;
  onPointer(cursor: Cursor & Person): void;
  onCollaborators(people: Person[]): void;
  /** 這一頁被刪掉，或自己不能再看了。 */
  onRemoved(): void;
  /** 等多久沒回應就當成連線壞了。 */
  ackTimeoutMs?: number;
}

type Ack<T> = ({ ok: true } & T) | { ok: false; error: { code: string; message: string } };

const ACK_TIMEOUT_MS = 10_000;
/** 第一次馬上重連（token 每 15 分鐘到期都會走到這裡），再失敗才慢慢拉長。 */
const RECONNECT_MS = [0, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

const isGone = (code: string) => code === 'forbidden' || code === 'not_found';

/**
 * 一頁的即時連線。斷線、token 到期、後端重啟都會自己連回來並重新加入；
 * 每次加入成功都會拿到伺服器上完整的內容。
 */
export class PageConnection {
  private readonly socket: Socket;
  private joined = false;
  private closed = false;
  private failures = 0;
  private handshakes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  /** 最後一次收到伺服器訊息的時間。電腦睡著時不會有斷線事件，要靠這個知道離開多久。 */
  private heardAt = 0;

  constructor(private readonly options: PageConnectionOptions) {
    this.socket = io(`${options.origin}/whiteboard`, {
      autoConnect: false,
      forceNew: true,
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5_000,
      auth: (send) => void this.authenticate(send),
    });
    this.socket.on('connect', () => void this.join());
    this.socket.on('disconnect', () => {
      this.lost();
      this.reconnectIfStopped();
    });
    this.socket.on('connect_error', () => this.reconnectIfStopped());
    this.socket.on('pageUpdate', ({ pageId, elements }) => {
      if (pageId === options.pageId) options.onUpdate(elements);
    });
    this.socket.on('pagePointer', (cursor) => {
      if (cursor.pageId === options.pageId) options.onPointer(cursor);
    });
    this.socket.on('pageCollaborators', ({ pageId, collaborators }) => {
      if (pageId === options.pageId) options.onCollaborators(collaborators);
    });
    this.socket.on('pageRemoved', ({ pageId }) => {
      if (pageId === options.pageId) this.removed();
    });
    this.socket.onAny(() => this.heard());
    this.socket.io.on('ping', () => this.heard());
    window.addEventListener('online', this.reconnectNow);
    document.addEventListener('visibilitychange', this.reconnectNow);
    this.socket.connect();
  }

  get socketId(): string | undefined {
    return this.socket.id;
  }

  /** 送出改動。沒連上、等不到回應、後端出錯都會 reject。 */
  async push(elements: readonly Element[]): Promise<PushResult> {
    // 沒連上時送出的訊息會被套件留著，重連後在加入頁面之前就送，後端一定不收
    if (!this.joined) throw new Error('offline');
    const ack = await this.ask<PushResult>('pageUpdate', { pageId: this.options.pageId, elements });
    this.heard();
    if (ack.ok) return ack;
    if (isGone(ack.error.code)) this.removed();
    throw new Error(ack.error.message);
  }

  /** 游標可以掉，送不出去就算了。 */
  sendCursor(cursor: Cursor): void {
    if (this.joined) this.socket.volatile.emit('pagePointer', { pageId: this.options.pageId, ...cursor });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    window.removeEventListener('online', this.reconnectNow);
    document.removeEventListener('visibilitychange', this.reconnectNow);
    this.socket.disconnect();
  }

  /** 拿不到 token 就讓後端拒絕，走一般的重連。等 token 的期間又重新連線時，只有最後一次算數。 */
  private async authenticate(send: (data: object) => void): Promise<void> {
    const handshake = ++this.handshakes;
    const token = await this.options.token().catch(() => undefined);
    if (handshake === this.handshakes) send({ token });
  }

  private async join(): Promise<void> {
    const { boardId, pageId } = this.options;
    const { id } = this.socket;
    const ack = await this.ask<{ elements: Element[]; collaborators: Person[] }>('joinPage', { boardId, pageId }).catch(
      () => null,
    );
    if (!ack || this.closed || this.socket.id !== id) return;
    if (ack.ok) {
      const awayMs = this.heardAt ? Date.now() - this.heardAt : 0;
      this.joined = true;
      this.failures = 0;
      this.heard();
      this.options.onJoined({ elements: ack.elements, collaborators: ack.collaborators, awayMs });
    } else if (isGone(ack.error.code)) {
      this.removed();
    } else {
      this.socket.disconnect();
    }
  }

  private async ask<T>(event: string, payload: object): Promise<Ack<T>> {
    const { id } = this.socket;
    try {
      return await this.socket.timeout(this.options.ackTimeoutMs ?? ACK_TIMEOUT_MS).emitWithAck(event, payload);
    } catch (err) {
      // 等不到回應：這條連線可能已經沒用了。重新連、重新拿一次伺服器的內容
      if (this.socket.connected && this.socket.id === id) this.socket.disconnect();
      throw err;
    }
  }

  private heard(): void {
    if (this.joined) this.heardAt = Date.now();
  }

  private lost(): void {
    if (!this.joined) return;
    this.joined = false;
    this.options.onLost();
  }

  private removed(): void {
    this.lost();
    this.close();
    this.options.onRemoved();
  }

  /** 伺服器主動斷線（token 到期）或拒絕連線、以及自己斷線時，套件不會自動重連。 */
  private reconnectIfStopped(): void {
    if (this.closed || this.socket.active) return;
    clearTimeout(this.timer);
    const wait = RECONNECT_MS[Math.min(this.failures++, RECONNECT_MS.length - 1)];
    this.timer = setTimeout(() => this.socket.connect(), wait);
  }

  /** 網路恢復、分頁切回來時，不等下一次重連時間。 */
  private readonly reconnectNow = (): void => {
    if (this.closed || this.socket.connected || document.visibilityState === 'hidden') return;
    clearTimeout(this.timer);
    this.socket.disconnect();
    this.socket.connect();
  };
}
