import { Excalidraw, Footer, MainMenu, useHandleLibrary } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import type { ExcalidrawImperativeAPI, ExcalidrawProps, LibraryItems } from '@excalidraw/excalidraw/types';
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BoardApi } from './api';
import { type PageNavigation, PageMenu, SaveStatus } from './BoardBar';
import type { CanvasInit, HostBridge, Theme } from './bridge';
import { transact } from './device_store';
import { PageSession, type PageStatus } from './page_session';

interface Props {
  init: CanvasInit;
  bridge: HostBridge;
  board: BoardApi;
  theme: Theme;
  navigation: PageNavigation;
  /** 換頁或離開前要做的事放在這裡，給外層呼叫。 */
  leave: MutableRefObject<() => Promise<boolean>>;
  /** 換頁、新增頁失敗之類，畫布以外的問題。 */
  problem: string | null;
  onRemoved(): void;
}

/** 內嵌瀏覽器裡不能下載檔案，匯出圖片的按鈕按了沒反應，所以拿掉。 */
const canDownload = !window.OideaBridge;

const UI_OPTIONS: ExcalidrawProps['UIOptions'] = {
  canvasActions: {
    // 背景色與深淺色不會存、別人也看不到；檔案開啟與另存由白板自己的儲存取代
    changeViewBackgroundColor: false,
    toggleTheme: false,
    loadScene: false,
    saveToActiveFile: false,
    export: false,
    saveAsImage: canDownload,
  },
};

/** 個人的素材庫，存在這台裝置。 */
function useDeviceLibrary(api: ExcalidrawImperativeAPI | null, userId: string) {
  const adapter = useMemo(
    () => ({
      load: async () => {
        const items = await transact<LibraryItems>('library', 'readonly', (store) => store.get(userId));
        return items ? { libraryItems: items } : null;
      },
      save: async ({ libraryItems }: { libraryItems: LibraryItems }) => {
        await transact('library', 'readwrite', (store) => void store.put(libraryItems, userId));
      },
    }),
    [userId],
  );
  // 不從外部網站匯入素材
  useHandleLibrary({ excalidrawAPI: api, adapter, validateLibraryUrl: () => false });
}

/** 連不上時多久之後說明一下，不要只顯示「載入中」。 */
const SLOW_MS = 8_000;

function Loading() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="page-loading" role="status">
      {slow ? '連不上伺服器，正在重試…' : '載入中…'}
    </div>
  );
}

export function PageCanvas({ init, bridge, board, theme, navigation, leave, problem, onRemoved }: Props) {
  const { pageId } = navigation;
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const session = useRef<PageSession | null>(null);
  const [status, setStatus] = useState<PageStatus>({ ready: false, state: 'saved', unsent: false, problem: null });
  useDeviceLibrary(api, init.user.id);

  const removed = useRef(onRemoved);
  removed.current = onRemoved;

  const onChange = useCallback(() => {
    // 第一次變動表示畫布自己的初始化做完了；在那之前放進去的內容會被它清掉
    session.current ??=
      apiRef.current &&
      new PageSession({
        api: apiRef.current,
        init,
        board,
        pageId,
        token: () => bridge.token(),
        onStatus: setStatus,
        onRemoved: () => removed.current(),
      });
    session.current?.changed();
  }, [init, board, pageId, bridge]);

  useEffect(() => {
    leave.current = async () => (await session.current?.leave()) ?? true;
    return () => {
      leave.current = async () => true;
      session.current?.dispose();
    };
  }, [leave]);

  // 宿主用這些決定離開前要不要提醒
  const stuck = status.problem !== null || (status.state === 'offline' && status.unsent);
  const saved = !status.unsent;
  useEffect(() => bridge.send({ type: stuck ? 'error' : saved ? 'saved' : 'dirty' }), [bridge, stuck, saved]);

  const bar = (
    <>
      <SaveStatus status={status} />
      <PageMenu {...navigation} />
    </>
  );
  return (
    <div className="page-canvas">
      <Excalidraw
        excalidrawAPI={(ready) => {
          apiRef.current = ready;
          setApi(ready);
        }}
        langCode="zh-TW"
        theme={theme}
        isCollaborating
        aiEnabled={false}
        UIOptions={UI_OPTIONS}
        onChange={onChange}
        onPointerUpdate={({ pointer, button }) => session.current?.moved(pointer, button)}
        onUserFollow={({ userToFollow, action }) => {
          if (action === 'FOLLOW') session.current?.follow(userToFollow.socketId);
        }}
        renderTopRightUI={(isMobile) => (isMobile ? <div className="board-bar mobile">{bar}</div> : null)}
      >
        {/* 寬版放左下角，右上角留給在線的人；窄版沒有這一列，放在工具列下面 */}
        <Footer>
          <div className="board-bar">{bar}</div>
        </Footer>
        <MainMenu>
          {canDownload && <MainMenu.DefaultItems.SaveAsImage />}
          <MainMenu.DefaultItems.SearchMenu />
          <MainMenu.DefaultItems.Help />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ClearCanvas />
        </MainMenu>
      </Excalidraw>
      {(status.problem ?? problem) && (
        <div className="page-problem" role="alert">
          {status.problem ?? problem}
        </div>
      )}
      {!status.ready && <Loading />}
    </div>
  );
}
