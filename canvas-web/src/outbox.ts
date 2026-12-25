import { startingWith, transact } from './device_store';
import { type Element, type Stamp, randomNonce, sameStamp, stampOf, supersedes } from './elements';

interface StoredElement {
  key: string[];
  element: Element;
}

/** 很快就送到的改動不用寫進裝置。 */
const WRITE_DELAY_MS = 1_000;

/**
 * 還沒送到伺服器的改動，在這台裝置留一份：離線時關掉分頁、瀏覽器當掉，下次打開這一頁會補送。
 *
 * 只要一直告訴它「現在還沒送到的全部」，裝置上的內容就會跟上。
 * 每個分頁寫自己的紀錄，同一個人開兩個分頁不會互相蓋掉。
 */
export class Outbox {
  private readonly prefix: string[];
  /** 裝置上目前有的：元素 id → 版本與紀錄的鍵。 */
  private readonly stored = new Map<string, { stamp: Stamp; keys: string[][] }>();
  private unsent: readonly Element[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly userId: string,
    private readonly pageId: string,
  ) {
    this.prefix = [userId, pageId, `${Date.now().toString(36)}-${randomNonce().toString(36)}`];
  }

  /** 上次沒送出去的改動。 */
  async load(): Promise<Element[]> {
    const records = await transact<StoredElement[]>('elements', 'readonly', (store) =>
      store.getAll(startingWith(this.userId, this.pageId)),
    ).catch(() => undefined);
    const newest = new Map<string, Element>();
    for (const { key, element } of records ?? []) {
      const known = this.stored.get(element.id);
      const newer = !known || supersedes(element, known.stamp);
      if (newer) newest.set(element.id, element);
      this.stored.set(element.id, {
        stamp: newer ? stampOf(element) : known.stamp,
        keys: [...(known?.keys ?? []), key],
      });
    }
    return [...newest.values()];
  }

  /** 現在還沒送到的全部。 */
  track(unsent: readonly Element[]): void {
    this.unsent = unsent;
    if (unsent.length === 0 && this.stored.size === 0) {
      clearTimeout(this.timer);
      this.timer = undefined;
    } else {
      this.timer ??= setTimeout(() => void this.write(), WRITE_DELAY_MS);
    }
  }

  /** 馬上寫進裝置（分頁要關了）。 */
  write(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const puts: StoredElement[] = [];
    const deletes: string[][] = [];
    const unsentIds = new Set(this.unsent.map((el) => el.id));
    for (const el of this.unsent) {
      const known = this.stored.get(el.id);
      if (known && sameStamp(el, known.stamp)) continue;
      const key = [...this.prefix, el.id];
      puts.push({ key, element: { ...el } });
      deletes.push(...(known?.keys ?? []).filter((old) => old[2] !== key[2]));
      this.stored.set(el.id, { stamp: stampOf(el), keys: [key] });
    }
    for (const [id, { keys }] of this.stored) {
      if (unsentIds.has(id)) continue;
      deletes.push(...keys);
      this.stored.delete(id);
    }
    if (puts.length > 0 || deletes.length > 0) {
      this.writing = transact('elements', 'readwrite', (store) => {
        for (const record of puts) store.put(record, record.key);
        for (const key of deletes) store.delete(key);
      }).then(
        () => undefined,
        () => undefined,
      );
    }
    return this.writing;
  }
}
