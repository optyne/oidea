import type { BinaryFileData } from '@excalidraw/excalidraw/types';
import type { Element } from './elements';
import type { PushResult } from './page_sync';

export interface PageInfo {
  id: string;
  position: number;
  format: string;
  updatedAt: string;
  /** 相對於 API 的簽章網址；還沒有縮圖是 null。 */
  thumbnailUrl: string | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }

  /** 伺服器看過內容後不收，原樣再送也一樣。 */
  get refused(): boolean {
    return this.status === 400 || this.status === 413 || this.status === 415 || this.status === 422;
  }
}

const TIMEOUT_MS = 60_000;
const MAX_THROTTLED = 6;
/** `keepalive` 的請求內容合計最多 64 KB（瀏覽器的規定）。 */
const MAX_KEEPALIVE_BYTES = 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 一個白板的接口。每次呼叫前都跟宿主要目前有效的 token，開著多久都不會失效。 */
export class BoardApi {
  private readonly root: string;
  private lastToken = '';

  constructor(
    private readonly apiBase: string,
    private readonly boardId: string,
    private readonly token: () => Promise<string>,
  ) {
    this.root = `${apiBase}/whiteboard/${encodeURIComponent(boardId)}`;
  }

  /** 頁面清單；還沒有頁時後端會補第一頁。 */
  pages(): Promise<PageInfo[]> {
    return this.request('GET', '/pages');
  }

  addPage(): Promise<PageInfo> {
    return this.request('POST', '/pages', { format: 'excalidraw' });
  }

  /** 後端會逐元素合併，不是覆寫。 */
  savePage(pageId: string, elements: readonly Element[]): Promise<PushResult> {
    return this.request('PUT', `/pages/${pageId}`, { elements });
  }

  saveThumbnail(pageId: string, thumbnail: string): Promise<unknown> {
    return this.request('PUT', `/pages/${pageId}/thumbnail`, { thumbnail });
  }

  saveImage({ id, mimeType, dataURL, created }: BinaryFileData): Promise<unknown> {
    return this.request('PUT', `/images/${encodeURIComponent(id)}`, { id, mimeType, dataURL, created });
  }

  loadImage(id: string): Promise<BinaryFileData> {
    return this.request('GET', `/images/${encodeURIComponent(id)}`);
  }

  /** 後端給的相對網址補上主機。 */
  urlOf(path: string): string {
    return /^https?:/.test(path) ? path : `${this.apiBase}${path}`;
  }

  /** 分頁要關了，來不及問 token 也等不到回應：用手上的 token 送出去就好。 */
  saveBeforeUnload(pageId: string, elements: readonly Element[]): void {
    const body = JSON.stringify({ elements });
    if (!this.lastToken || new TextEncoder().encode(body).length > MAX_KEEPALIVE_BYTES) return;
    void fetch(`${this.root}/pages/${pageId}`, {
      method: 'PUT',
      headers: this.headers(this.lastToken),
      body,
      keepalive: true,
    }).catch(() => undefined);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    let renewed = false;
    let throttled = 0;
    for (;;) {
      const token = await this.token();
      this.lastToken = token;
      const response = await this.fetch(`${this.root}${path}`, { method, headers: this.headers(token), body: payload });
      if (response.ok) return (await response.json()) as T;
      // token 剛好在路上過期：再要一個新的試一次
      if (response.status === 401 && !renewed) {
        renewed = true;
        continue;
      }
      if (response.status === 429 && throttled < MAX_THROTTLED) {
        const seconds = Number(response.headers.get('retry-after')) || 2 ** throttled;
        throttled++;
        await sleep(Math.min(seconds, 60) * 1000);
        continue;
      }
      const reason = (await response.json().catch(() => null)) as { message?: unknown } | null;
      throw new ApiError(response.status, String(reason?.message ?? response.statusText));
    }
  }

  private async fetch(url: string, init: RequestInit): Promise<Response> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: abort.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private headers(token: string): Record<string, string> {
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  }
}
