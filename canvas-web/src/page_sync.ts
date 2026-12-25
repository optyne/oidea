import type { Canvas } from './canvas';
import { type Element, type Stamp, isSendable, randomNonce, sameStamp, stampOf, supersedes } from './elements';

export type RefusedReason = 'invalid' | 'too_large' | 'page_full';

export interface PushResult {
  /** 伺服器上版本比較新的元素，照收。 */
  rejected?: Element[];
  /** 伺服器沒有收下的元素。 */
  refused?: { id: string | null; reason: RefusedReason }[];
}

export interface SyncState {
  online: boolean;
  /** 還有改動沒送到伺服器。 */
  pending: boolean;
  /** 伺服器沒有收下的元素：只有這台裝置有。 */
  refused: ReadonlyMap<string, RefusedReason>;
}

export interface PageSyncOptions {
  canvas: Canvas;
  /** 送出一批改動。連線斷了或等不到回應就 reject。 */
  push(elements: Element[]): Promise<PushResult>;
  /** 還沒送到伺服器的全部元素；每次檢查都給完整的一份（畫布上的物件，要存就要複製）。 */
  onUnsent(elements: readonly Element[]): void;
  onState(state: SyncState): void;
}

/** 這段時間內自己的改動與收到的更新，合成一次處理。 */
const SETTLE_MS = 40;
/** 一則訊息的大小。後端單則上限 1 MB，超過會直接斷線。 */
const MAX_BATCH_BYTES = 400_000;
const MAX_BATCH_ELEMENTS = 2_000;
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;
/** 後端的刪除標記留 24 小時（backend/src/whiteboard/scene.ts）；這裡抓短一點，容許時鐘誤差。 */
const TOMBSTONE_TTL_MS = 23.5 * 3600_000;

const byId = (elements: readonly Element[]) => new Map(elements.map((el) => [el.id, el]));

/** 版本比 `above` 新的刪除標記。 */
const tombstoneOf = (element: Element, above: number): Element => ({
  ...element,
  isDeleted: true,
  version: Math.max(element.version, above) + 1,
  versionNonce: randomNonce(),
});

/** 從前面開始取一則訊息放得下的量；單一元素就超過時自己一批。給的是複本，畫布之後再改也不影響。 */
function nextBatch(elements: readonly Element[]): Element[] {
  const encoder = new TextEncoder();
  const batch: Element[] = [];
  let bytes = 0;
  for (const el of elements) {
    bytes += encoder.encode(JSON.stringify(el)).length;
    if (batch.length > 0 && (bytes > MAX_BATCH_BYTES || batch.length >= MAX_BATCH_ELEMENTS)) break;
    batch.push({ ...el });
  }
  return batch;
}

/**
 * 一頁畫布與伺服器的同步。
 *
 * 不記「做了哪些事」，每次都把畫布與「伺服器上的內容」整個比一遍：伺服器比較新的就合進畫布，
 * 畫布比較新的就送出去。所以重複、漏收、順序亂掉、斷線重連都不用特別處理，比完就會一樣。
 */
export class PageSync {
  /** 伺服器上的內容（就目前所知）。畫布會直接改它自己的元素，所以這裡的物件不可以放進畫布。 */
  private server = new Map<string, Element>();
  /** 每個元素最近一次兩邊相同的版本；跟畫布上的不同，就是自己改過。 */
  private readonly agreed = new Map<string, Stamp>();
  /** 最近一次交給畫布的伺服器版本。畫布沒有留下的不要一直重給。 */
  private readonly offered = new Map<string, Stamp>();
  /** 自己正在編輯、同時別人也送來新版本的元素。 */
  private readonly contested = new Set<string>();
  /** 上次看到的畫布元素。要留原本的物件：Excalidraw 直接改元素，消失前最後的樣子才看得到。 */
  private seen: ReadonlyMap<string, Element> = new Map();
  private readonly refusals = new Map<string, Stamp & { reason: RefusedReason }>();
  /** 加入頁面的回應還沒到，就先收到的更新。 */
  private early: Element[] = [];
  private outgoing: Element[] = [];
  private refused = new Map<string, RefusedReason>();

  private online = false;
  private sending = false;
  /** 每次連上、斷線都加一，舊連線的回應就不理。 */
  private session = 0;
  private retryMs = RETRY_FIRST_MS;
  private settleTimer?: ReturnType<typeof setTimeout>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(private readonly options: PageSyncOptions) {}

  /** 加入頁面成功。`snapshot` 是伺服器上完整的內容，`awayMs` 是多久沒跟伺服器說話。 */
  connected(snapshot: readonly Element[], awayMs = 0): void {
    this.startSession(true);
    this.server = new Map();
    this.refusals.clear();
    for (const el of snapshot) this.learn(el);
    for (const el of this.early.splice(0)) this.learn(el);
    if (awayMs > TOMBSTONE_TTL_MS) this.dropPurged();
    this.reconcile();
  }

  disconnected(): void {
    this.startSession(false);
    this.early = [];
    this.reconcile();
  }

  /** 收到別人的更新。 */
  receive(elements: readonly Element[]): void {
    if (!this.online) {
      this.early.push(...elements);
      return;
    }
    for (const el of elements) this.learn(el);
    this.settle();
  }

  /** 畫布有變動（包括剛套用別人的更新）。 */
  changed(): void {
    this.settle();
  }

  /** 放回上次關掉時還沒送出去的改動。 */
  restore(elements: readonly Element[]): void {
    if (elements.length === 0) return;
    this.options.canvas.merge(elements);
    this.reconcile();
  }

  /** 不等合併的時間，馬上送出。回傳還沒送到伺服器的（包括正在路上的）。 */
  flush(): readonly Element[] {
    this.reconcile();
    return this.outgoing;
  }

  dispose(): void {
    this.startSession(false);
    this.disposed = true;
    clearTimeout(this.settleTimer);
  }

  private startSession(online: boolean): void {
    this.session++;
    this.online = online;
    this.sending = false;
    this.retryMs = RETRY_FIRST_MS;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private learn(element: Element): void {
    const known = this.server.get(element.id);
    if (!known || supersedes(element, known)) this.server.set(element.id, element);
  }

  private settle(): void {
    if (!this.disposed) this.settleTimer ??= setTimeout(() => this.reconcile(), SETTLE_MS);
  }

  private reconcile(): void {
    clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    if (this.disposed) return;
    this.pull();
    this.collect();
    this.options.onState({
      online: this.online,
      pending: this.sending || this.outgoing.length > 0,
      refused: this.refused,
    });
    void this.send();
  }

  /** 伺服器比較新的，合進畫布。 */
  private pull(): void {
    const { canvas } = this.options;
    const local = byId(canvas.elements());
    const editing = canvas.editing();
    const incoming: Element[] = [];
    for (const [id, theirs] of this.server) {
      const mine = local.get(id);
      if (!mine) {
        const last = this.seen.get(id);
        // 畫布把縮到看不見的元素直接拿掉、不留刪除標記；補一個，別人那邊才會消失
        if (last && !last.isDeleted && !isSendable(last)) incoming.push(tombstoneOf(last, theirs.version));
        // 其他沒有刪除標記就消失的（例如拖進一個檔案把整個畫布換掉），不當成刪除，放回來
        else if (last || !sameStamp(theirs, this.offered.get(id))) incoming.push(theirs);
      } else if (!supersedes(theirs, mine)) {
        this.contested.delete(id);
      } else if (editing.has(id)) {
        this.contested.add(id);
      } else if (this.contested.delete(id) && !sameStamp(mine, this.agreed.get(id))) {
        // 編輯途中別人也改了同一個：留下自己剛打好的內容
        canvas.raise(mine, theirs.version);
      } else {
        incoming.push(theirs);
      }
    }
    for (const [id, last] of this.seen) {
      if (!local.has(id) && !this.server.has(id) && !last.isDeleted && isSendable(last)) incoming.push(last);
    }
    if (incoming.length > 0) {
      canvas.merge(incoming);
      for (const el of incoming) this.offered.set(el.id, stampOf(el));
    }
    this.seen = byId(canvas.elements());
  }

  /** 畫布比較新的，準備送出。 */
  private collect(): void {
    this.outgoing = [];
    this.refused = new Map();
    for (const mine of this.seen.values()) {
      const theirs = this.server.get(mine.id);
      if (theirs && sameStamp(mine, theirs)) {
        this.agreed.set(mine.id, theirs);
        continue;
      }
      // 伺服器沒有、自己也刪掉了：沒有別人看過，不用送
      if (theirs ? !supersedes(mine, theirs) : mine.isDeleted) continue;
      if (!isSendable(mine)) continue;
      const refusal = this.refusals.get(mine.id);
      if (refusal && sameStamp(mine, refusal)) this.refused.set(mine.id, refusal.reason);
      else this.outgoing.push(mine);
    }
    this.options.onUnsent([...this.outgoing, ...[...this.refused.keys()].map((id) => this.seen.get(id)!)]);
  }

  private async send(): Promise<void> {
    if (!this.online || this.sending || this.retryTimer || this.outgoing.length === 0) return;
    const { session } = this;
    const batch = nextBatch(this.outgoing);
    this.sending = true;
    let result: PushResult;
    try {
      result = await this.options.push(batch);
    } catch {
      if (session !== this.session) return;
      this.sending = false;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.reconcile();
      }, this.retryMs);
      this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
      return;
    }
    if (session !== this.session) return;
    this.sending = false;
    this.retryMs = RETRY_FIRST_MS;
    this.accepted(batch, result);
    this.reconcile();
  }

  private accepted(batch: Element[], { rejected = [], refused = [] }: PushResult): void {
    const reasons = new Map(refused.map((r) => [r.id, r.reason]));
    const newer = byId(rejected);
    for (const el of batch) {
      const reason = reasons.get(el.id);
      if (reason) {
        this.refusals.set(el.id, { ...stampOf(el), reason });
      } else if (!newer.has(el.id)) {
        this.learn(el);
        this.agreed.set(el.id, el);
      }
    }
    for (const el of rejected) this.learn(el);
  }

  /**
   * 離線超過刪除標記的保留時間：伺服器沒有的元素，可能是別人刪掉、標記也清掉了。
   * 送到過、之後自己沒再改的就跟著刪掉；自己改過或沒送到過的照樣補上去。
   */
  private dropPurged(): void {
    const { canvas } = this.options;
    const purged = canvas
      .elements()
      .filter((el) => !el.isDeleted && !this.server.has(el.id) && sameStamp(el, this.agreed.get(el.id)));
    if (purged.length > 0) canvas.merge(purged.map((el) => tombstoneOf(el, el.version)));
  }
}
