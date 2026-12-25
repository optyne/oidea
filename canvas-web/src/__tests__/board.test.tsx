import 'fake-indexeddb/auto';
import { CaptureUpdateAction } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, ExcalidrawProps } from '@excalidraw/excalidraw/types';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageInfo } from '../api';
import App from '../App';
import { transact } from '../device_store';
import type { Element } from '../elements';
import { TestBackend } from '../testing/backend';
import { rect } from '../testing/elements';
import { MOUNT_TIMEOUT_MS } from '../testing/mount';

/** 目前畫面上那個 Excalidraw 的控制介面：測試用它代替使用者動手畫。其他都是真的。 */
const canvas = vi.hoisted(() => ({ api: null as ExcalidrawImperativeAPI | null }));
vi.mock('@excalidraw/excalidraw', async (importOriginal) => {
  const real = await importOriginal<typeof import('@excalidraw/excalidraw')>();
  const { createElement } = await import('react');
  const Excalidraw = (props: ExcalidrawProps) =>
    createElement(real.Excalidraw, {
      ...props,
      excalidrawAPI: (api) => {
        canvas.api = api;
        props.excalidrawAPI?.(api);
      },
    });
  return { ...real, Excalidraw };
});

const ORIGIN = window.location.origin;
const BOARD = 'board';

const page = (id: string, over: Partial<PageInfo> = {}): PageInfo => ({
  id,
  position: 0,
  format: 'excalidraw',
  updatedAt: '2026-01-01T00:00:00.000Z',
  thumbnailUrl: null,
  ...over,
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/**
 * 整個畫布：真的 App、真的 Excalidraw、真的即時連線（TestBackend）。
 * 假的只有上一層的宿主視窗與 REST 接口。
 */
describe('白板畫面（App）', { timeout: MOUNT_TIMEOUT_MS }, () => {
  const realParent = Object.getOwnPropertyDescriptor(window, 'parent')!;
  let backend: TestBackend;
  let root: Root | undefined;
  let container: HTMLElement;
  /** 後端的頁面清單。 */
  let pages: PageInfo[];
  /** 不是 200 的話，頁面清單回這個錯誤。 */
  let pagesStatus: number;
  let addStatus: number;
  let calls: Call[];
  /** 送給宿主的訊息。 */
  let sent: Record<string, unknown>[];
  let host: Window;

  const eventually = (check: () => void, timeout = 15_000) => vi.waitFor(check, { timeout, interval: 20 });
  const idle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const fromHost = (message: object) =>
    window.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message), source: host, origin: ORIGIN }));

  const sentOf = (...types: string[]) => sent.filter((message) => types.includes(message.type as string));
  /** 宿主收到的儲存狀態，依序。 */
  const states = () => sentOf('dirty', 'saved', 'error').map((message) => message.type);
  const pageChanges = () => sentOf('pageChanged').map(({ pageId, format }) => ({ pageId, format }));
  const requests = (method: string, path: string) => calls.filter((call) => call.method === method && call.path === path);

  const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  const menuItems = () => [...container.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];
  const notice = () => container.querySelector('.notice')?.textContent ?? null;
  const alert = () => container.querySelector('[role="alert"]')?.textContent ?? null;
  const hasCanvas = () => container.querySelector('.excalidraw') !== null;

  const choose = async (label: string) => {
    toggle()!.click();
    await eventually(() => expect(menuItems().length).toBeGreaterThan(0));
    menuItems()
      .find((item) => item.textContent === label)!
      .click();
  };

  /** 畫一個東西（跟使用者自己畫的一樣會送出去）。 */
  const draw = (...added: Element[]) =>
    canvas.api!.updateScene({
      elements: [...(canvas.api!.getSceneElementsIncludingDeleted() as readonly Element[]), ...added],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });

  const mount = () => {
    root = createRoot(container);
    root.render(<App />);
  };

  /** 宿主打開白板的某一頁，等到畫得了為止。 */
  const openBoard = async (pageId: string, { theme = 'light', ready = true } = {}) => {
    mount();
    await eventually(() => expect(sentOf('ready')).toHaveLength(1));
    fromHost({
      type: 'init',
      token: backend.token,
      boardId: BOARD,
      pageId,
      apiBase: `${backend.origin}/api`,
      user: { id: 'u1', displayName: '小明' },
      theme,
    });
    if (ready) await pageReady(pageId);
  };

  const pageReady = (pageId: string) =>
    eventually(() => {
      expect(backend.joinedPages[backend.joinedPages.length - 1]).toBe(pageId);
      expect(container.querySelector('.page-loading')).toBeNull();
      expect(hasCanvas()).toBe(true);
      expect(toggle()).not.toBeNull();
    }, MOUNT_TIMEOUT_MS - 5_000);

  beforeEach(async () => {
    for (const store of ['elements', 'images', 'library'] as const) await transact(store, 'readwrite', (s) => void s.clear());
    backend = await new TestBackend().start();
    canvas.api = null;
    pages = [page('p1'), page('p2'), page('p3')];
    pagesStatus = 200;
    addStatus = 200;
    calls = [];
    sent = [];

    container = document.createElement('div');
    document.body.append(container);

    const frame = document.createElement('iframe');
    document.body.append(frame);
    host = frame.contentWindow!;
    host.postMessage = ((message: string, target: string) => {
      expect(target).toBe(ORIGIN);
      const parsed = JSON.parse(message) as Record<string, unknown>;
      sent.push(parsed);
      // 宿主隨時給得出目前有效的 token
      if (parsed.type === 'tokenRequest') {
        queueMicrotask(() => fromHost({ type: 'token', requestId: parsed.requestId, token: backend.token }));
      }
    }) as Window['postMessage'];
    Object.defineProperty(window, 'parent', { value: host, configurable: true });

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        const prefix = `${backend.origin}/api/whiteboard/${BOARD}`;
        if (!url.startsWith(prefix)) throw new Error(`unexpected request: ${url}`);
        const method = init.method ?? 'GET';
        const path = url.slice(prefix.length);
        calls.push({ method, path, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
        if (path === '/pages' && method === 'GET') {
          return pagesStatus === 200 ? json(pages) : json({ message: 'no' }, pagesStatus);
        }
        if (path === '/pages' && method === 'POST') {
          if (addStatus !== 200) return json({ message: 'no' }, addStatus);
          const added = page(`p${pages.length + 1}`);
          pages = [...pages, added];
          return json(added);
        }
        return json({});
      }),
    );
  });

  afterEach(async () => {
    root?.unmount();
    root = undefined;
    await backend.stop();
    Object.defineProperty(window, 'parent', realParent);
    vi.unstubAllGlobals();
  });

  it('不是從 Oidea 打開（沒有宿主）→ 說明一下，不連線', async () => {
    Object.defineProperty(window, 'parent', realParent);
    mount();
    await eventually(() => expect(notice()).toBe('請從 Oidea 打開白板。'));
    expect(sent).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('宿主給了設定才打開：照宿主的深淺色、指定的那一頁，並回報已儲存', async () => {
    mount();
    await eventually(() => expect(sentOf('ready')).toHaveLength(1));
    expect(notice()).toBe('載入中…');
    expect(calls).toEqual([]);
    root!.unmount();
    sent = [];

    await openBoard('p2', { theme: 'dark' });
    expect(container.querySelector('.app')?.getAttribute('data-theme')).toBe('dark');
    expect(container.querySelector('.excalidraw')?.classList.contains('theme--dark')).toBe(true);
    expect(toggle()?.textContent).toBe('第 2 / 3 頁');
    expect(backend.joinedPages).toEqual(['p2']);
    await eventually(() => expect(container.querySelector('[role="status"].save-status')?.textContent).toBe('已儲存'));
    expect(states()).toEqual(['saved']);
    expect(pageChanges()).toEqual([]); // 宿主自己開的那一頁不用再通知

    fromHost({ type: 'theme', theme: 'light' });
    await eventually(() => expect(container.querySelector('.app')?.getAttribute('data-theme')).toBe('light'));
    expect(container.querySelector('.excalidraw')?.classList.contains('theme--dark')).toBe(false);
  });

  it('換頁：選單列出所有頁；先把這一頁存好再換，並通知宿主', async () => {
    await openBoard('p1');
    const listed = requests('GET', '/pages').length;
    let savedBeforeLeaving: boolean | undefined;
    const post = host.postMessage;
    host.postMessage = ((message: string, target: string) => {
      if (JSON.parse(message).type === 'pageChanged') savedBeforeLeaving = backend.elements.has('last-stroke');
      post(message, target);
    }) as Window['postMessage'];

    toggle()!.click();
    await eventually(() => expect(menuItems().map((item) => item.textContent)).toEqual(['第 1 頁', '第 2 頁', '第 3 頁', '＋ 新增一頁']));
    // 打開選單會重新拿一次清單（別人可能剛加了頁）
    await eventually(() => expect(requests('GET', '/pages')).toHaveLength(listed + 1));

    draw(rect('last-stroke'));
    menuItems()[2].click();
    await eventually(() => expect(pageChanges()).toEqual([{ pageId: 'p3', format: 'excalidraw' }]));
    expect(savedBeforeLeaving).toBe(true);
    await pageReady('p3');
    expect(backend.joinedPages).toEqual(['p1', 'p3']);
    expect(toggle()?.textContent).toBe('第 3 / 3 頁');
    expect(menuItems()).toEqual([]);
  });

  it('新增一頁 → 建一個 Excalidraw 的頁並直接打開', async () => {
    await openBoard('p1');
    await choose('＋ 新增一頁');
    await eventually(() => expect(pageChanges()).toEqual([{ pageId: 'p4', format: 'excalidraw' }]));
    expect(requests('POST', '/pages').map((call) => call.body)).toEqual([{ format: 'excalidraw' }]);
    await pageReady('p4');
    expect(toggle()?.textContent).toBe('第 4 / 4 頁');
    expect(alert()).toBeNull();
  });

  it('新增失敗 → 留在原本那一頁並說明；之後換頁成功就不再顯示', async () => {
    await openBoard('p1');
    addStatus = 500;
    await choose('＋ 新增一頁');
    await eventually(() => expect(alert()).toBe('沒有新增成功，請稍後再試。'));
    expect(pageChanges()).toEqual([]);
    expect(toggle()?.textContent).toBe('第 1 / 3 頁');
    expect(backend.joinedPages).toEqual(['p1']);

    await choose('第 2 頁');
    await pageReady('p2');
    expect(alert()).toBeNull();
  });

  it('iPad 手寫的頁只給看縮圖，不開畫布；選單還是可以換回別頁', async () => {
    pages = [page('p1'), page('p2', { format: 'pencilkit', thumbnailUrl: '/whiteboard/board/pages/p2/thumbnail?sig=1' }), page('p3')];
    await openBoard('p1');
    await choose('第 2 頁（iPad 手寫）');
    await eventually(() => expect(pageChanges()).toEqual([{ pageId: 'p2', format: 'pencilkit' }]));
    await eventually(() => expect(container.querySelector('.handwriting')).not.toBeNull());
    expect(hasCanvas()).toBe(false);
    expect(container.querySelector('.handwriting img')?.getAttribute('src')).toBe(
      `${backend.origin}/api/whiteboard/board/pages/p2/thumbnail?sig=1`,
    );
    expect(container.querySelector('.handwriting p')?.textContent).toBe(
      '這一頁是 iPad 手寫筆跡，要用 iPad 的 App 編輯，這裡只能看縮圖。',
    );
    expect(toggle()?.textContent).toBe('第 2 / 3 頁');
    expect(backend.joinedPages).toEqual(['p1']); // 手寫頁沒有即時連線

    await choose('第 3 頁');
    await pageReady('p3');
    expect(container.querySelector('.handwriting')).toBeNull();
    expect(pageChanges()).toEqual([
      { pageId: 'p2', format: 'pencilkit' },
      { pageId: 'p3', format: 'excalidraw' },
    ]);
  });

  it('宿主直接打開 iPad 手寫的頁、還沒有縮圖 → 只有說明', async () => {
    pages = [page('p1', { format: 'pencilkit' })];
    await openBoard('p1', { ready: false });
    await eventually(() => expect(container.querySelector('.handwriting p')).not.toBeNull());
    expect(container.querySelector('.handwriting img')).toBeNull();
    expect(hasCanvas()).toBe(false);
    expect(backend.joins).toBe(0);
  });

  it.each([403, 404])('白板不在了或沒有權限（頁面清單回 %i）→ 只顯示說明', async (status) => {
    pagesStatus = status;
    await openBoard('p1', { ready: false });
    await eventually(() => expect(notice()).toBe('這個白板已經被刪除，或你沒有權限查看。'));
    expect(hasCanvas()).toBe(false);
    expect(toggle()).toBeNull();
  });

  it('一時拿不到頁面清單（後端出錯）→ 不當成白板不見了，過幾秒再拿', async () => {
    pagesStatus = 500;
    await openBoard('p1', { ready: false });
    await eventually(() => expect(requests('GET', '/pages')).toHaveLength(1));
    await idle(200);
    expect(notice()).toBeNull();
    expect(toggle()).toBeNull(); // 還不知道有幾頁
    pagesStatus = 200;
    await eventually(() => expect(toggle()?.textContent).toBe('第 1 / 3 頁'));
    expect(requests('GET', '/pages')).toHaveLength(2);
    expect(notice()).toBeNull();
  });

  describe('正在看的這一頁被刪掉', () => {
    it('換到補上來的下一頁', async () => {
      await openBoard('p2');
      pages = [pages[0], pages[2]];
      backend.removePage('p2');
      await eventually(() => expect(pageChanges()).toEqual([{ pageId: 'p3', format: 'excalidraw' }]));
      await pageReady('p3');
      expect(toggle()?.textContent).toBe('第 2 / 2 頁');
      expect(backend.joinedPages).toEqual(['p2', 'p3']);
    });

    it('刪掉的是最後一頁 → 換到前一頁', async () => {
      await openBoard('p3');
      pages = pages.slice(0, 2);
      backend.removePage('p3');
      await eventually(() => expect(pageChanges()).toEqual([{ pageId: 'p2', format: 'excalidraw' }]));
      await pageReady('p2');
      expect(toggle()?.textContent).toBe('第 2 / 2 頁');
    });

    it('別頁被刪掉不受影響', async () => {
      await openBoard('p1');
      pages = pages.slice(0, 2);
      backend.removePage('p3');
      await idle(300);
      expect(pageChanges()).toEqual([]);
      expect(backend.joinedPages).toEqual(['p1']);
      expect(hasCanvas()).toBe(true);
    });

    it('其實是整個白板不能看了 → 顯示說明', async () => {
      await openBoard('p1');
      pagesStatus = 403;
      backend.removePage('p1');
      await eventually(() => expect(notice()).toBe('這個白板已經被刪除，或你沒有權限查看。'));
      expect(hasCanvas()).toBe(false);
      expect(pageChanges()).toEqual([]);
    });

    it('清單裡其實還在（剛被加回來）→ 過幾秒重新打開同一頁', async () => {
      await openBoard('p1');
      backend.removePage('p1');
      await eventually(() => expect(pageChanges()).toEqual([{ pageId: 'p1', format: 'excalidraw' }]));
      await eventually(() => expect(backend.joinedPages).toEqual(['p1', 'p1']));
      await pageReady('p1');
      expect(toggle()?.textContent).toBe('第 1 / 3 頁');
    });
  });

  describe('回報給宿主的儲存狀態（離開前要不要提醒）', () => {
    it('畫了還沒存到 → dirty；斷線又有沒送的 → error；連回來補送完 → saved', async () => {
      await openBoard('p1');
      await eventually(() => expect(states()).toEqual(['saved']));

      backend.answers = false; // 後端收到但還沒回應
      draw(rect('x'));
      await eventually(() => expect(states()).toEqual(['saved', 'dirty']));

      await backend.stop();
      await eventually(() => expect(states()).toEqual(['saved', 'dirty', 'error']));

      backend.answers = true;
      await backend.start();
      // 連回來到補送完之間可能再報一次 dirty
      await eventually(() => expect(states().slice(3).filter((state) => state !== 'dirty')).toEqual(['saved']));
      expect(states()[states().length - 1]).toBe('saved');
      expect(backend.elements.has('x')).toBe(true);
      expect(alert()).toBeNull();
    });

    it('伺服器不收的內容 → error，並在畫面上說明', async () => {
      await openBoard('p1');
      backend.refuses.set('huge', 'too_large');
      draw(rect('huge'));
      await eventually(() => expect(alert()).toBe('有一個物件太大，沒有存到伺服器。'));
      await eventually(() => expect(states()[states().length - 1]).toBe('error'));
      expect(backend.elements.has('huge')).toBe(false);
    });

    it('宿主要離開（flush）→ 把還沒送的送完，回報是不是都存好了', async () => {
      await openBoard('p1');
      draw(rect('x'));
      fromHost({ type: 'flush' });
      await eventually(() => expect(sentOf('flushed')).toEqual([{ type: 'flushed', saved: true }]));
      expect(backend.elements.has('x')).toBe(true);

      backend.answers = false;
      draw(rect('y'));
      fromHost({ type: 'flush' });
      await eventually(() => expect(sentOf('flushed')).toHaveLength(2));
      expect(sentOf('flushed')[1]).toEqual({ type: 'flushed', saved: false });
    });
  });
});
