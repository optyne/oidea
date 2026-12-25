import { useEffect, useRef, useState } from 'react';
import type { PageInfo } from './api';
import type { PageStatus } from './page_session';

export interface PageNavigation {
  pages: readonly PageInfo[];
  pageId: string;
  onOpen(page: PageInfo): void;
  onAdd(): void;
  /** 選單打開時重新拿一次清單：別人可能剛加了新的頁。 */
  onRefresh(): void;
}

const LABELS: Record<PageStatus['state'], string> = { saved: '已儲存', saving: '儲存中', offline: '離線' };
/** 換 token、後端重啟這種一下子就恢復的斷線，不要一直閃「離線」。 */
const OFFLINE_DELAY_MS = 1_500;

function useSteady(state: PageStatus['state']): PageStatus['state'] {
  const [shown, setShown] = useState(state);
  useEffect(() => {
    const timer = setTimeout(() => setShown(state), state === 'offline' ? OFFLINE_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [state]);
  return shown;
}

export function SaveStatus({ status }: { status: PageStatus }) {
  const state = useSteady(status.state);
  const hint =
    state === 'offline'
      ? '連不上伺服器，可以繼續畫，恢復連線後會自動補送'
      : state === 'saving'
        ? '正在存到伺服器'
        : '全部存到伺服器了';
  return (
    <span className={`save-status ${state}`} role="status" title={hint}>
      {LABELS[state]}
    </span>
  );
}

export function PageMenu({ pages, pageId, onOpen, onAdd, onRefresh }: PageNavigation) {
  const [shown, setShown] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const index = pages.findIndex((page) => page.id === pageId);

  useEffect(() => {
    if (!shown) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setShown(false);
      }
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
    };
  }, [shown]);

  if (index < 0) return null;
  const choose = (act: () => void) => () => {
    setShown(false);
    act();
  };
  return (
    <div className="page-menu" ref={root}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={shown}
        aria-label={`第 ${index + 1} 頁，共 ${pages.length} 頁`}
        onClick={() => {
          if (!shown) onRefresh();
          setShown(!shown);
        }}
      >
        第 {index + 1} / {pages.length} 頁
      </button>
      {shown && (
        <div role="menu" className="page-menu-list">
          {pages.map((page, i) => (
            <button
              key={page.id}
              type="button"
              role="menuitemradio"
              aria-checked={page.id === pageId}
              onClick={choose(() => page.id !== pageId && onOpen(page))}
            >
              第 {i + 1} 頁{page.format === 'pencilkit' && '（iPad 手寫）'}
            </button>
          ))}
          <button type="button" role="menuitem" className="add" onClick={choose(onAdd)}>
            ＋ 新增一頁
          </button>
        </div>
      )}
    </div>
  );
}
