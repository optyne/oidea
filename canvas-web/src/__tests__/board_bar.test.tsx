import { act } from 'react';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageInfo } from '../api';
import { PageMenu, type PageNavigation, SaveStatus } from '../BoardBar';
import type { PageStatus } from '../page_session';

const page = (id: string, over: Partial<PageInfo> = {}): PageInfo => ({
  id,
  position: 0,
  format: 'excalidraw',
  updatedAt: '2026-01-01T00:00:00.000Z',
  thumbnailUrl: null,
  ...over,
});

describe('白板的工具列', () => {
  let root: Root;
  let container: HTMLElement;
  const show = (node: React.ReactNode) => act(() => root.render(node));
  const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click());

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
    vi.useRealTimers();
  });

  describe('PageMenu（換頁選單）', () => {
    const pages = [page('p1'), page('p2', { format: 'pencilkit' }), page('p3')];
    let navigation: { [K in 'onOpen' | 'onAdd' | 'onRefresh']: ReturnType<typeof vi.fn> };
    const menu = (pageId = 'p1', list: readonly PageInfo[] = pages) =>
      show(<PageMenu {...({ pages: list, pageId, ...navigation } as unknown as PageNavigation)} />);
    const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    const items = () => [...container.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];

    beforeEach(() => {
      navigation = { onOpen: vi.fn(), onAdd: vi.fn(), onRefresh: vi.fn() };
    });

    it('顯示現在是第幾頁；清單還沒有這一頁時不顯示', () => {
      menu('p3');
      expect(toggle()?.textContent).toBe('第 3 / 3 頁');
      expect(toggle()?.getAttribute('aria-label')).toBe('第 3 頁，共 3 頁');
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
      expect(items()).toEqual([]);

      menu('p3', []);
      expect(container.innerHTML).toBe('');
    });

    it('打開時重新拿一次清單，列出每一頁（標出 iPad 手寫與目前這一頁）和新增', () => {
      menu('p1');
      click(toggle());
      expect(navigation.onRefresh).toHaveBeenCalledTimes(1);
      expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
      expect(items().map((item) => item.textContent)).toEqual(['第 1 頁', '第 2 頁（iPad 手寫）', '第 3 頁', '＋ 新增一頁']);
      expect(items().map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', null]);

      // 再按一次是收起來，不用再拿清單
      click(toggle());
      expect(items()).toEqual([]);
      expect(navigation.onRefresh).toHaveBeenCalledTimes(1);
    });

    it('選別頁 → 換過去並收起選單；選目前這一頁只收起選單', () => {
      menu('p1');
      click(toggle());
      click(items()[2]);
      expect(navigation.onOpen).toHaveBeenCalledTimes(1);
      expect(navigation.onOpen).toHaveBeenCalledWith(pages[2]);
      expect(items()).toEqual([]);

      click(toggle());
      click(items()[0]);
      expect(navigation.onOpen).toHaveBeenCalledTimes(1);
      expect(items()).toEqual([]);
    });

    it('新增一頁', () => {
      menu('p1');
      click(toggle());
      click(items()[3]);
      expect(navigation.onAdd).toHaveBeenCalledTimes(1);
      expect(navigation.onOpen).not.toHaveBeenCalled();
      expect(items()).toEqual([]);
    });

    it('按 Esc 或點選單以外的地方會收起來；點選單裡面不會', () => {
      menu('p1');
      click(toggle());
      act(() => void items()[1].dispatchEvent(new Event('pointerdown', { bubbles: true })));
      expect(items()).toHaveLength(4);
      act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })));
      expect(items()).toHaveLength(4);

      act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
      expect(items()).toEqual([]);

      click(toggle());
      expect(items()).toHaveLength(4);
      act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      expect(items()).toEqual([]);
      expect(navigation.onOpen).not.toHaveBeenCalled();
    });
  });

  describe('SaveStatus（儲存狀態）', () => {
    const status = (state: PageStatus['state']): PageStatus => ({ ready: true, state, unsent: state !== 'saved', problem: null });
    const label = () => container.querySelector('[role="status"]');
    const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

    beforeEach(() => {
      vi.useFakeTimers();
    });

    it('已儲存、儲存中各有說明', () => {
      show(<SaveStatus status={status('saved')} />);
      expect(label()?.textContent).toBe('已儲存');
      expect(label()?.className).toBe('save-status saved');
      expect(label()?.getAttribute('title')).toBe('全部存到伺服器了');

      show(<SaveStatus status={status('saving')} />);
      wait(0);
      expect(label()?.textContent).toBe('儲存中');
      expect(label()?.className).toBe('save-status saving');
      expect(label()?.getAttribute('title')).toBe('正在存到伺服器');
    });

    it('斷線超過 1.5 秒才顯示離線', () => {
      show(<SaveStatus status={status('saved')} />);
      show(<SaveStatus status={status('offline')} />);
      wait(1_499);
      expect(label()?.textContent).toBe('已儲存');
      wait(1);
      expect(label()?.textContent).toBe('離線');
      expect(label()?.className).toBe('save-status offline');
      expect(label()?.getAttribute('title')).toContain('恢復連線後會自動補送');

      // 連回來馬上換掉
      show(<SaveStatus status={status('saved')} />);
      wait(0);
      expect(label()?.textContent).toBe('已儲存');
    });

    it('一下子就連回來（換 token、後端重啟）→ 不會閃離線', () => {
      show(<SaveStatus status={status('saving')} />);
      const shown: (string | null)[] = [];
      const watch = () => shown.push(label()?.textContent ?? null);
      show(<SaveStatus status={status('offline')} />);
      wait(1_000);
      watch();
      show(<SaveStatus status={status('saving')} />);
      wait(1_000);
      watch();
      wait(5_000);
      watch();
      expect(shown).toEqual(['儲存中', '儲存中', '儲存中']);
    });
  });
});
