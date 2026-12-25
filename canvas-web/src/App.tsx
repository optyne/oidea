import { type MutableRefObject, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, BoardApi, type PageInfo } from './api';
import { PageMenu } from './BoardBar';
import { type CanvasInit, HostBridge, type Theme } from './bridge';
import { PageCanvas } from './PageCanvas';
import './styles.css';

type Leave = MutableRefObject<() => Promise<boolean>>;

const RETRY_MS = 3_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function Notice({ children }: { children: ReactNode }) {
  return <div className="notice">{children}</div>;
}

export default function App() {
  // undefined＝還沒連；null＝沒有宿主
  const [bridge, setBridge] = useState<HostBridge | null | undefined>(undefined);
  const [init, setInit] = useState<CanvasInit | null>(null);
  const [theme, setTheme] = useState<Theme>('light');
  const leave: Leave = useRef(async () => true);

  useEffect(() => {
    const connected = HostBridge.connect({
      onInit: (received) => {
        setTheme(received.theme);
        setInit(received);
      },
      onTheme: setTheme,
      onFlush: () => leave.current(),
    });
    setBridge(connected);
    return () => connected?.close();
  }, []);

  return (
    <div className="app" data-theme={theme}>
      {bridge === null ? (
        <Notice>請從 Oidea 打開白板。</Notice>
      ) : bridge && init ? (
        <Board bridge={bridge} init={init} theme={theme} leave={leave} />
      ) : (
        <Notice>載入中…</Notice>
      )}
    </div>
  );
}

function Board({ bridge, init, theme, leave }: { bridge: HostBridge; init: CanvasInit; theme: Theme; leave: Leave }) {
  const board = useMemo(() => new BoardApi(init.apiBase, init.boardId, () => bridge.token()), [bridge, init]);
  const [pages, setPages] = useState<readonly PageInfo[]>([]);
  const [pageId, setPageId] = useState(init.pageId);
  /** 第幾次打開頁面；同一頁也可能要重新打開。 */
  const [visit, setVisit] = useState(0);
  const [gone, setGone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const closed = useRef(false);

  /** 重新拿頁面清單。拿不到（網路問題）回 null；白板不在了或沒有權限回空的。 */
  const refresh = useCallback(async (): Promise<PageInfo[] | null> => {
    try {
      const next = await board.pages();
      setPages(next);
      return next;
    } catch (err) {
      if (!(err instanceof ApiError && (err.status === 403 || err.status === 404))) return null;
      setGone(true);
      return [];
    }
  }, [board]);

  /** 重新拿頁面清單，拿到為止。 */
  const reload = useCallback(async (): Promise<PageInfo[]> => {
    for (;;) {
      const next = await refresh();
      if (next || closed.current) return next ?? [];
      await sleep(RETRY_MS);
    }
  }, [refresh]);

  useEffect(() => {
    closed.current = false;
    void reload();
    return () => void (closed.current = true);
  }, [reload]);

  const show = (page: PageInfo) => {
    setProblem(null);
    setPageId(page.id);
    setVisit((n) => n + 1);
    bridge.send({ type: 'pageChanged', pageId: page.id, format: page.format });
  };

  const open = async (page: PageInfo) => {
    await leave.current();
    show(page);
  };

  const add = async () => {
    try {
      const page = await board.addPage();
      await refresh();
      await open(page);
    } catch {
      setProblem('沒有新增成功，請稍後再試。');
    }
  };

  /** 這一頁被刪掉，或自己不能再看這個白板了：看清單決定是哪一種。 */
  const removed = async () => {
    const index = pages.findIndex((page) => page.id === pageId);
    const left = await reload();
    // 其實還在（例如剛被重新加回工作空間）：過一下再打開同一頁
    const same = left.find((page) => page.id === pageId);
    if (same) await sleep(RETRY_MS);
    const next = same ?? left[Math.min(Math.max(index, 0), left.length - 1)];
    if (next && !closed.current) show(next);
  };

  if (gone) return <Notice>這個白板已經被刪除，或你沒有權限查看。</Notice>;

  const navigation = {
    pages,
    pageId,
    onOpen: (page: PageInfo) => void open(page),
    onAdd: () => void add(),
    onRefresh: () => void refresh(),
  };
  const page = pages.find((p) => p.id === pageId);
  if (page && page.format !== 'excalidraw') {
    return (
      <div className="handwriting">
        <div className="board-bar">
          <PageMenu {...navigation} />
        </div>
        {page.thumbnailUrl ? <img src={board.urlOf(page.thumbnailUrl)} alt="這一頁的縮圖" /> : null}
        <p>這一頁是 iPad 手寫筆跡，要用 iPad 的 App 編輯，這裡只能看縮圖。</p>
        {problem && <p role="alert">{problem}</p>}
      </div>
    );
  }
  return (
    <PageCanvas
      key={`${pageId}/${visit}`}
      bridge={bridge}
      init={init}
      board={board}
      theme={theme}
      navigation={navigation}
      leave={leave}
      problem={problem}
      onRemoved={() => void removed()}
    />
  );
}
