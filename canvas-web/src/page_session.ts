import { CaptureUpdateAction, newElementWith } from '@excalidraw/excalidraw';
import type { BinaryFileData, Collaborator, ExcalidrawImperativeAPI, SocketId } from '@excalidraw/excalidraw/types';
import { ApiError, type BoardApi } from './api';
import type { CanvasInit } from './bridge';
import { excalidrawCanvas } from './canvas';
import { startingWith, transact } from './device_store';
import type { Element } from './elements';
import { ImageSync } from './image_sync';
import { Outbox } from './outbox';
import { type Cursor, PageConnection, type Person } from './page_connection';
import { PageSync, type PushResult, type RefusedReason } from './page_sync';
import { ThumbnailKeeper, renderThumbnail } from './thumbnail';

export interface PageStatus {
  /** 第一次拿到伺服器的內容之前是 false，這時不能讓人以為畫布是空的。 */
  ready: boolean;
  state: 'saved' | 'saving' | 'offline';
  /** 還有東西只存在這台裝置。 */
  unsent: boolean;
  /** 伺服器不收的內容，要讓使用者知道。 */
  problem: string | null;
}

export interface PageSessionOptions {
  api: ExcalidrawImperativeAPI;
  init: CanvasInit;
  board: BoardApi;
  pageId: string;
  token(): Promise<string>;
  onStatus(status: PageStatus): void;
  onRemoved(): void;
}

const CURSOR_INTERVAL_MS = 40;
const LEAVE_TIMEOUT_MS = 1_500;
/** 讀這台裝置上的備份，等太久就先不管它。 */
const DEVICE_TIMEOUT_MS = 2_000;

const PROBLEMS: Record<RefusedReason, string> = {
  page_full: '這一頁的內容已經滿了，新的內容沒有存到伺服器。請新增一頁繼續。',
  too_large: '有一個物件太大，沒有存到伺服器。',
  invalid: '有些內容的格式不支援，沒有存到伺服器。',
};
const IMAGE_PROBLEM = '有圖片太大或格式不支援，沒有存到伺服器。';

const within = <T>(promise: Promise<T>, ms: number, otherwise: T): Promise<T> =>
  Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(otherwise), ms))]);

/** 打開一頁之後在背後做的事：連線、同步內容、圖片、縮圖、別人的游標、這台裝置上的備份。 */
export class PageSession {
  private readonly sync: PageSync;
  private readonly images: ImageSync;
  private readonly thumbnail: ThumbnailKeeper;
  private readonly outbox: Outbox;
  private connection?: PageConnection;
  private readonly people = new Map<SocketId, Collaborator>();
  private peopleFrame = 0;
  private cursor?: Cursor;
  private cursorTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  private ready = false;
  private online = false;
  private pending = false;
  private uploading = false;
  private refused: RefusedReason | undefined;
  private imageRefused = false;
  private reported = '';
  /** 等著送完好離開的。 */
  private readonly leaving: (() => void)[] = [];

  constructor(private readonly options: PageSessionOptions) {
    const { api, init, board, pageId } = options;
    this.outbox = new Outbox(init.user.id, pageId);
    this.thumbnail = new ThumbnailKeeper(async () => board.saveThumbnail(pageId, await renderThumbnail(api)));
    this.sync = new PageSync({
      canvas: excalidrawCanvas(api),
      push: (elements) => this.push(elements),
      onUnsent: (elements) => this.outbox.track(elements),
      onState: ({ online, pending, refused }) => {
        this.online = online;
        this.pending = pending;
        this.refused = refused.values().next().value;
        this.report();
      },
    });
    this.images = new ImageSync({
      elements: () => this.elements(),
      files: () => api.getFiles(),
      addFiles: (files) => api.addFiles(files),
      upload: (file) => this.upload(file),
      download: (id) => board.loadImage(id),
      onUploaded: (id) => this.markUploaded(id),
      onState: ({ uploading, refused }) => {
        this.uploading = uploading;
        this.imageRefused = refused.size > 0;
        this.report();
      },
    });
    window.addEventListener('pagehide', this.beforeUnload);
    document.addEventListener('visibilitychange', this.whenHidden);
    void this.start();
  }

  /** 畫布有變動。 */
  changed(): void {
    this.sync.changed();
    if (this.ready) this.images.check();
  }

  /** 自己的游標移動。 */
  moved(pointer: Cursor['pointer'], button: Cursor['button']): void {
    this.cursor = { pointer, button, selectedElementIds: this.options.api.getAppState().selectedElementIds };
    this.cursorTimer ??= setTimeout(() => {
      this.cursorTimer = undefined;
      if (this.cursor) this.connection?.sendCursor(this.cursor);
    }, CURSOR_INTERVAL_MS);
  }

  /** 跟著某個人：把畫面移到他的游標。 */
  follow(socketId: SocketId): void {
    const pointer = this.people.get(socketId)?.pointer;
    if (!pointer) return;
    const { api } = this.options;
    const { width, height, scrollX, scrollY, zoom } = api.getAppState();
    const left = (pointer.x + scrollX) * zoom.value;
    const top = (pointer.y + scrollY) * zoom.value;
    if (left > 0 && left < width && top > 0 && top < height) return;
    api.updateScene({
      appState: { scrollX: width / 2 / zoom.value - pointer.x, scrollY: height / 2 / zoom.value - pointer.y },
    });
  }

  /** 要離開這一頁了：把還沒送的送完、縮圖更新好。回報是不是全部存到伺服器了。 */
  async leave(): Promise<boolean> {
    this.persist();
    if (this.busy && this.online) {
      await within(new Promise<void>((resolve) => this.leaving.push(resolve)), LEAVE_TIMEOUT_MS, undefined);
    }
    if (this.online) await within(this.thumbnail.flush(), LEAVE_TIMEOUT_MS, undefined);
    return !this.unsent;
  }

  dispose(): void {
    if (this.disposed) return;
    this.persist();
    this.disposed = true;
    window.removeEventListener('pagehide', this.beforeUnload);
    document.removeEventListener('visibilitychange', this.whenHidden);
    clearTimeout(this.cursorTimer);
    cancelAnimationFrame(this.peopleFrame);
    this.thumbnail.dispose();
    this.images.dispose();
    this.sync.dispose();
    this.connection?.close();
  }

  private async start(): Promise<void> {
    const { init, pageId } = this.options;
    await within(this.restore(), DEVICE_TIMEOUT_MS, undefined);
    if (this.disposed) return;
    this.connection = new PageConnection({
      origin: new URL(init.apiBase).origin,
      boardId: init.boardId,
      pageId,
      token: this.options.token,
      onJoined: (page) => this.joined(page.elements, page.collaborators, page.awayMs),
      onLost: () => {
        this.people.clear();
        this.showPeople();
        this.sync.disconnected();
      },
      onUpdate: (updated) => this.sync.receive(updated),
      onPointer: (cursor) => this.pointed(cursor),
      onCollaborators: (people) => this.setPeople(people),
      onRemoved: () => this.options.onRemoved(),
    });
  }

  /** 放回上次沒送出去的改動與圖片。這台裝置讀得慢時，晚一點放回來也沒關係。 */
  private async restore(): Promise<void> {
    const [elements, files] = await Promise.all([this.outbox.load(), this.loadPendingImages()]);
    if (this.disposed) return;
    if (files.length > 0) this.options.api.addFiles(files);
    this.sync.restore(elements);
  }

  private joined(elements: Element[], people: Person[], awayMs: number): void {
    const { api } = this.options;
    this.sync.connected(elements, awayMs);
    this.setPeople(people);
    if (!this.ready) {
      this.ready = true;
      if (api.getSceneElements().length > 0) api.scrollToContent(undefined, { fitToContent: true, animate: false });
      this.report();
    }
    this.images.check();
  }

  private async push(elements: Element[]): Promise<PushResult> {
    if (!this.connection) throw new Error('offline');
    const [first] = elements;
    const result =
      elements.length === 1 && JSON.stringify(first).length > MAX_SOCKET_CHARS
        ? await this.pushLarge(first)
        : await this.connection.push(elements);
    this.thumbnail.changed();
    return result;
  }

  private async pushLarge(element: Element): Promise<PushResult> {
    try {
      return await this.options.board.savePage(this.options.pageId, [element]);
    } catch (err) {
      if (err instanceof ApiError && err.refused) return { refused: [{ id: element.id, reason: 'too_large' }] };
      throw err;
    }
  }

  private elements(): readonly Element[] {
    return this.options.api.getSceneElementsIncludingDeleted() as readonly Element[];
  }

  private get busy(): boolean {
    return this.pending || this.uploading;
  }

  private get unsent(): boolean {
    return this.busy || !!this.refused || this.imageRefused;
  }

  private report(): void {
    const status: PageStatus = {
      ready: this.ready,
      state: !this.online ? 'offline' : this.busy ? 'saving' : 'saved',
      unsent: this.unsent,
      problem: this.refused ? PROBLEMS[this.refused] : this.imageRefused ? IMAGE_PROBLEM : null,
    };
    // 沒變就不通知：通知會重畫畫布，重畫又會觸發下一次檢查，會停不下來
    const key = JSON.stringify(status);
    if (key !== this.reported) {
      this.reported = key;
      this.options.onStatus(status);
    }
    if (!this.busy || !this.online) for (const resolve of this.leaving.splice(0)) resolve();
  }

  // ── 圖片 ──

  private get imageKey(): [string, string] {
    return [this.options.init.user.id, this.options.init.boardId];
  }

  /** 還沒上傳成功就關掉的圖片。 */
  private async loadPendingImages(): Promise<BinaryFileData[]> {
    const files = await transact<BinaryFileData[]>('images', 'readonly', (store) =>
      store.getAll(startingWith(...this.imageKey)),
    ).catch(() => undefined);
    return files ?? [];
  }

  private async upload(file: BinaryFileData): Promise<void> {
    const key = [...this.imageKey, file.id];
    void transact('images', 'readwrite', (store) => void store.put(file, key)).catch(() => undefined);
    await this.options.board.saveImage(file);
    void transact('images', 'readwrite', (store) => void store.delete(key)).catch(() => undefined);
  }

  private markUploaded(fileId: string): void {
    const waiting = (el: Element) => el.type === 'image' && el.fileId === fileId && el.status !== 'saved';
    const elements = this.elements();
    if (!elements.some(waiting)) return;
    this.options.api.updateScene({
      elements: elements.map((el) => (waiting(el) ? newElementWith(el, { status: 'saved' } as Partial<Element>) : el)),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }

  // ── 其他人 ──

  private setPeople(people: Person[]): void {
    const present = new Set<string>(people.map((person) => person.socketId));
    for (const socketId of this.people.keys()) if (!present.has(socketId)) this.people.delete(socketId);
    for (const { socketId, userId, displayName } of people) {
      this.people.set(socketId as SocketId, {
        ...this.people.get(socketId as SocketId),
        id: userId,
        socketId: socketId as SocketId,
        username: displayName,
        isCurrentUser: socketId === this.connection?.socketId,
      });
    }
    this.showPeople();
  }

  private pointed({ socketId, userId, displayName, pointer, button, selectedElementIds }: Cursor & Person): void {
    const id = socketId as SocketId;
    this.people.set(id, {
      ...this.people.get(id),
      id: userId,
      socketId: id,
      username: displayName,
      pointer,
      button,
      selectedElementIds,
    });
    this.showPeople();
    if (this.options.api.getAppState().userToFollow?.socketId === id) this.follow(id);
  }

  /** 游標很密，一個畫格更新一次就好。 */
  private showPeople(): void {
    this.peopleFrame ||= requestAnimationFrame(() => {
      this.peopleFrame = 0;
      this.options.api.updateScene({ collaborators: new Map(this.people) });
    });
  }

  // ── 分頁要關了 ──

  /** 馬上送出，還沒送到的在這台裝置留一份。 */
  private persist(): readonly Element[] {
    const unsent = this.sync.flush();
    void this.outbox.write();
    return unsent;
  }

  private readonly whenHidden = (): void => {
    if (document.visibilityState === 'hidden') this.persist();
  };

  private readonly beforeUnload = (): void => {
    const unsent = this.persist();
    if (unsent.length > 0) this.options.board.saveBeforeUnload(this.options.pageId, unsent);
  };
}

/** 單一元素超過這個大小就改走一般的接口（即時連線單則上限 1 MB，中文一個字算三個位元組）。 */
const MAX_SOCKET_CHARS = 300_000;
