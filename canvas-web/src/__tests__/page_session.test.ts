import 'fake-indexeddb/auto';
import type { BinaryFileData } from '@excalidraw/excalidraw/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type BoardApi } from '../api';
import { transact } from '../device_store';
import type { Element } from '../elements';
import { Outbox } from '../outbox';
import { PageSession, type PageStatus } from '../page_session';
import { TestBackend } from '../testing/backend';
import { rect } from '../testing/elements';
import { MOUNT_TIMEOUT_MS, RealCanvas } from '../testing/mount';

const PNG = { id: 'pic', mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA', created: 1 } as unknown as BinaryFileData;
const image = (over: object = {}) => rect('img', { type: 'image', fileId: 'pic', status: 'pending', scale: [1, 1], ...over });
const add = (...added: Element[]) => (elements: readonly Element[]) => [...elements, ...added];

/** 一頁打開之後的全部：真的 Excalidraw、真的連線、真的裝置資料庫；只有 REST 接口是假的。 */
describe('PageSession（打開一頁）', { timeout: MOUNT_TIMEOUT_MS }, () => {
  let backend: TestBackend;
  /** 這個白板已經上傳的圖片。 */
  let images: Map<string, BinaryFileData>;
  let board: { [K in 'savePage' | 'saveThumbnail' | 'saveImage' | 'loadImage' | 'saveBeforeUnload']: ReturnType<typeof vi.fn> };
  const sessions: PageSession[] = [];

  const open = async ({ ready = true, pageId = 'page' } = {}) => {
    let session: PageSession | undefined;
    const canvas = await RealCanvas.mount(() => session?.changed());
    const statuses: PageStatus[] = [];
    const onRemoved = vi.fn();
    session = new PageSession({
      api: canvas.api,
      init: {
        token: '',
        boardId: 'board',
        pageId,
        apiBase: `${backend.origin}/api`,
        user: { id: 'u1', displayName: '小明' },
        theme: 'light',
      },
      board: board as unknown as BoardApi,
      pageId,
      token: async () => backend.token,
      onStatus: (status) => {
        statuses.push(status);
        canvas.api.refresh(); // 跟真的畫面一樣，狀態一變就重畫
      },
      onRemoved,
    });
    sessions.push(session);
    const status = () => statuses[statuses.length - 1];
    if (ready) await vi.waitFor(() => expect(status()).toMatchObject({ ready: true, state: 'saved' }), 10_000);
    return { canvas, session, statuses, status, onRemoved };
  };
  const eventually = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 20 });
  const idle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeEach(async () => {
    for (const store of ['elements', 'images'] as const) await transact(store, 'readwrite', (s) => void s.clear());
    backend = await new TestBackend().start();
    images = new Map();
    board = {
      savePage: vi.fn(async () => ({})),
      saveThumbnail: vi.fn(async () => ({})),
      saveImage: vi.fn(async (file: BinaryFileData) => void images.set(file.id, file)),
      loadImage: vi.fn(async (id: string) => {
        const file = images.get(id);
        if (!file) throw new ApiError(404, 'not found');
        return file;
      }),
      saveBeforeUnload: vi.fn(),
    };
  });
  afterEach(async () => {
    for (const session of sessions.splice(0)) session.dispose();
    await backend.stop();
    vi.restoreAllMocks();
  });

  it('打開看得到原本的內容，畫了就存；沒事做的時候不會一直重畫', async () => {
    backend.elements.set('old', rect('old', { index: 'a0' }));
    const { canvas, statuses, status } = await open();
    expect(canvas.visible()).toEqual(['old']);
    canvas.act(add(rect('new')));
    await eventually(() => expect(backend.elements.has('new')).toBe(true));
    await eventually(() => expect(status()).toEqual({ ready: true, state: 'saved', unsent: false, problem: null }));
    const { length } = statuses;
    await idle(500);
    expect(statuses).toHaveLength(length);
  });

  it('離線時畫完就關掉，下次打開會補送', async () => {
    const first = await open();
    await backend.stop();
    await eventually(() => expect(first.status().state).toBe('offline'));
    first.canvas.act(add(rect('offline')));
    await eventually(() => expect(first.status().unsent).toBe(true));
    expect(await first.session.leave()).toBe(false);
    first.session.dispose();
    await backend.start();
    const second = await open();
    await eventually(() => expect(backend.elements.has('offline')).toBe(true));
    expect(second.canvas.visible()).toEqual(['offline']);
    await eventually(() => expect(second.status().unsent).toBe(false));
    expect(await second.session.leave()).toBe(true);
    expect(await new Outbox('u1', 'page').load()).toEqual([]);
  });

  it('這台裝置讀得很慢：先打開，備份晚點放回來，不會因此弄丟', async () => {
    const before = new Outbox('u1', 'page');
    before.track([rect('kept')]);
    await before.write();
    const { load } = Outbox.prototype;
    vi.spyOn(Outbox.prototype, 'load').mockImplementation(async function (this: Outbox) {
      await idle(2_600);
      return load.call(this);
    });
    const { canvas } = await open();
    expect(canvas.visible()).toEqual([]);
    canvas.act(add(rect('meanwhile')));
    await eventually(() => expect([...backend.elements.keys()].sort()).toEqual(['kept', 'meanwhile']));
  });

  it('離開前等送完並更新縮圖；分頁突然關掉時另外送一次', async () => {
    const { canvas, session } = await open();
    expect(await session.leave()).toBe(true);
    expect(board.saveThumbnail).not.toHaveBeenCalled(); // 只是看看，不用更新
    canvas.act(add(rect('last')));
    expect(await session.leave()).toBe(true);
    expect(backend.elements.has('last')).toBe(true);
    expect(board.saveThumbnail.mock.calls).toEqual([['page', btoa('png')]]);
    canvas.act(add(rect('closing')));
    window.dispatchEvent(new Event('pagehide'));
    expect(board.saveBeforeUnload).toHaveBeenCalledWith('page', [expect.objectContaining({ id: 'closing' })]);
  });

  it('很大的單一元素改走一般接口，伺服器不收就告訴使用者，不會一直重試', async () => {
    const { canvas, status } = await open();
    board.savePage.mockRejectedValue(new ApiError(413, 'too large'));
    canvas.act(add(rect('huge', { customData: { note: 'x'.repeat(400_000) } }), rect('small')));
    await eventually(() => expect(status()).toMatchObject({ state: 'saved', unsent: true }));
    expect(status().problem).toContain('太大');
    expect(backend.elements.has('small')).toBe(true);
    await idle(1_500);
    expect(board.savePage).toHaveBeenCalledTimes(1);
  });

  it('圖片：插入後上傳並通知別人；還沒傳完就關掉，下次打開接著傳', async () => {
    board.saveImage.mockRejectedValue(new TypeError('Failed to fetch'));
    const first = await open();
    first.canvas.api.addFiles([PNG]);
    first.canvas.act(add(image()));
    await eventually(() => expect(backend.elements.has('img')).toBe(true));
    expect(first.status()).toMatchObject({ state: 'saving', unsent: true });
    first.session.dispose();

    board.saveImage.mockImplementation(async (file: BinaryFileData) => void images.set(file.id, file));
    const second = await open({ ready: false });
    await eventually(() => expect(images.get('pic')).toEqual(PNG));
    await eventually(() => expect(backend.elements.get('img')).toMatchObject({ status: 'saved' }));
    expect(second.canvas.api.getFiles().pic).toMatchObject({ dataURL: PNG.dataURL });
    await eventually(async () => expect(await transact<number>('images', 'readonly', (s) => s.count())).toBe(0));

    const other = await open();
    await eventually(() => expect(other.canvas.api.getFiles().pic).toMatchObject({ dataURL: PNG.dataURL }));
  });

  it('看得到別人的游標與名字，自己標成自己；對方離開就消失', async () => {
    const mine = await open();
    const theirs = await open();
    theirs.session.moved({ x: 10, y: 20, tool: 'pointer' }, 'up');
    const people = () => [...mine.canvas.api.getAppState().collaborators.values()];
    await eventually(() => {
      expect(people()).toHaveLength(2);
      expect(people().find((p) => !p.isCurrentUser)).toMatchObject({ username: '同事', pointer: { x: 10, y: 20 } });
    });
    theirs.session.dispose();
    await eventually(() => expect(people().map((p) => p.isCurrentUser)).toEqual([true]));
  });

  it('這一頁被刪掉要通知外層', async () => {
    const { onRemoved } = await open();
    backend.removePage('page');
    await eventually(() => expect(onRemoved).toHaveBeenCalledTimes(1));
  });
});
