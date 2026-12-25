import { RefusedReason, SceneElement, byOrder, isSafeId, parseSceneElement, supersedes } from './scene-element';

/**
 * 刪除標記保留多久。這段時間內離線的人帶著舊內容回來，刪掉的東西不會復活；
 * 畫布端也用同一個時間判斷「伺服器沒有這個元素」是已經清掉、還是沒收到。
 */
export const TOMBSTONE_TTL_MS = 24 * 3600_000;
/** 一頁的上限（JSON 位元組）。一般圖形約 600 位元組，大約兩萬多個。 */
export const MAX_SCENE_BYTES = 16 * 1024 * 1024;

export interface Refused {
  id: string | null;
  reason: RefusedReason;
}

export interface MergeResult {
  /** 採用的元素：要寫進資料庫、要轉給其他人。 */
  accepted: SceneElement[];
  /** 伺服器的版本比較新的元素：還給送的人。 */
  newer: SceneElement[];
  /** 沒有收下的（格式不對、太大、這一頁滿了）。 */
  refused: Refused[];
}

/** 一頁的內容：逐元素合併，與送達的順序、重複次數無關。 */
export class Scene {
  private readonly elements = new Map<string, SceneElement>();
  private readonly sizes = new Map<string, number>();
  /** 元素 id → 伺服器收到「刪除」的時間（毫秒）。 */
  private readonly deletedAt = new Map<string, number>();
  /** 資料庫裡有、但通不過檢查的元素：不送給畫布，寫回時原樣留著。 */
  private unreadable: unknown[] = [];
  private totalBytes = 0;

  /**
   * 解析資料庫裡的場景。內容看不懂就丟例外：呼叫端會讓這一頁打不開，
   * 而不是當成空白頁、之後又把原本的內容蓋掉。
   */
  static parse(data: Uint8Array | null, now: number): Scene {
    const scene = new Scene();
    if (!data || data.length === 0) return scene;
    const raw = JSON.parse(Buffer.from(data).toString('utf8')) as {
      elements?: unknown;
      deletedAt?: Record<string, unknown>;
      unreadable?: unknown;
    };
    if (!Array.isArray(raw?.elements)) throw new Error('scene has no elements array');
    const deletedAt = new Map(Object.entries(raw.deletedAt ?? {}));
    for (const item of raw.elements) {
      const parsed = parseSceneElement(item);
      if (!parsed.ok) {
        scene.unreadable.push(item);
        continue;
      }
      const current = scene.elements.get(parsed.element.id);
      if (current && !supersedes(parsed.element, current)) continue;
      const at = deletedAt.get(parsed.element.id);
      scene.put(parsed.element, parsed.bytes, typeof at === 'number' ? at : now);
    }
    if (Array.isArray(raw.unreadable)) scene.unreadable.push(...raw.unreadable);
    return scene;
  }

  get size(): number {
    return this.elements.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  get(id: string): SceneElement | undefined {
    return this.elements.get(id);
  }

  /** 全部元素（含刪除標記），依前後順序。 */
  snapshot(): SceneElement[] {
    return [...this.elements.values()].sort(byOrder);
  }

  merge(incoming: readonly unknown[], now: number): MergeResult {
    const accepted = new Map<string, SceneElement>();
    const newer = new Map<string, SceneElement>();
    const refused: Refused[] = [];
    for (const raw of incoming) {
      const parsed = parseSceneElement(raw);
      if (!parsed.ok) {
        const id = (raw as { id?: unknown } | null)?.id;
        refused.push({ id: isSafeId(id) ? id : null, reason: parsed.reason });
        continue;
      }
      const { element, bytes } = parsed;
      const current = this.elements.get(element.id);
      if (current && !supersedes(element, current)) {
        if (supersedes(current, element) && !accepted.has(element.id)) newer.set(element.id, current);
        continue;
      }
      const growth = bytes - (this.sizes.get(element.id) ?? 0);
      if (growth > 0 && this.totalBytes + growth > MAX_SCENE_BYTES) {
        refused.push({ id: element.id, reason: 'page_full' });
        continue;
      }
      this.put(element, bytes, now);
      accepted.set(element.id, element);
      newer.delete(element.id);
    }
    return {
      accepted: [...accepted.values()].sort(byOrder),
      newer: [...newer.values()].sort(byOrder),
      refused,
    };
  }

  /** 清掉過了保留時間的刪除標記；回傳清了幾個。 */
  purge(now: number): number {
    let purged = 0;
    for (const [id, at] of this.deletedAt) {
      if (now - at < TOMBSTONE_TTL_MS) continue;
      this.totalBytes -= this.sizes.get(id) ?? 0;
      this.elements.delete(id);
      this.sizes.delete(id);
      this.deletedAt.delete(id);
      purged++;
    }
    return purged;
  }

  serialize(): Buffer<ArrayBuffer> {
    return Buffer.from(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: this.snapshot(),
        ...(this.deletedAt.size > 0 ? { deletedAt: Object.fromEntries(this.deletedAt) } : {}),
        ...(this.unreadable.length > 0 ? { unreadable: this.unreadable } : {}),
      }),
    );
  }

  private put(element: SceneElement, bytes: number, now: number): void {
    this.totalBytes += bytes - (this.sizes.get(element.id) ?? 0);
    this.elements.set(element.id, element);
    this.sizes.set(element.id, bytes);
    if (element.isDeleted) this.deletedAt.set(element.id, now);
    else this.deletedAt.delete(element.id);
  }
}
