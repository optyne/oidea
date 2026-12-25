import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { SceneElement } from './scene-element';
import { rect } from './testing/elements';
import { WhiteboardApp, startWhiteboardApp, storedElements } from './testing/whiteboard-app';

const HOUR = 3600_000;
const base64 = (text: string) => Buffer.from(text).toString('base64');
/** 1×1 的 PNG。 */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** 白板的 REST 接口（spec §6.2）：真的 Nest 應用程式與 Postgres，物件儲存放在記憶體。 */
describePg('白板接口（真的 Postgres）', (prisma) => {
  let wb: WhiteboardApp;
  let workspaceId: string;
  let ann: string;
  let bob: string;
  let outsider: string;

  beforeAll(async () => {
    const seeded = await seedWorkspace(prisma, ['ann', 'bob']);
    workspaceId = seeded.workspaceId;
    ann = seeded.users.ann;
    bob = seeded.users.bob;
    outsider = await seedUser(prisma, 'outsider');
    wb = await startWhiteboardApp(prisma);
  });

  afterEach(() => {
    wb.storage.down = false;
    wb.clock.offsetMs = 0;
  });

  afterAll(async () => {
    await wb.app.close();
  });

  const newBoard = async (title = '測試') => {
    const res = await wb.api(ann, 'POST', '/whiteboard', { workspaceId, title });
    expect(res.status).toBe(201);
    return res.body as { id: string; title: string };
  };
  const listPages = async (boardId: string) =>
    (await wb.api(ann, 'GET', `/whiteboard/${boardId}/pages`)).body as Array<{
      id: string;
      position: number;
      format: string;
      thumbnailUrl: string | null;
    }>;
  const boardInList = async (boardId: string) => {
    const list = await wb.api(ann, 'GET', `/whiteboard/workspace/${workspaceId}`);
    return list.body.find((b: { id: string }) => b.id === boardId);
  };

  describe('白板', () => {
    it('新白板直接有第一頁（多人畫布），列表帶頁數與縮圖欄位；不外流內部的 data', async () => {
      const board = await newBoard('設計討論');
      const pages = await listPages(board.id);
      expect(pages).toEqual([
        { id: expect.any(String), position: 0, format: 'excalidraw', updatedAt: expect.any(String), thumbnailUrl: null },
      ]);
      const listed = await boardInList(board.id);
      expect(listed).toEqual({
        id: board.id,
        workspaceId,
        projectId: null,
        title: '設計討論',
        description: null,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        pageCount: 1,
        thumbnailUrl: null,
      });
    });

    it('指定專案時，專案要在同一個工作空間：別的工作空間的、不存在的、已刪除的都是 400，不建立白板', async () => {
      const other = await seedWorkspace(prisma, ['stranger']);
      await prisma.workspaceMember.create({ data: { workspaceId: other.workspaceId, userId: ann } });
      const foreign = await prisma.project.create({ data: { workspaceId: other.workspaceId, name: '別人的專案' } });
      const deleted = await prisma.project.create({ data: { workspaceId, name: '刪掉的', deletedAt: new Date() } });
      const mine = await prisma.project.create({ data: { workspaceId, name: '自己的專案' } });
      const before = await prisma.whiteboard.count({ where: { workspaceId } });
      for (const projectId of [foreign.id, deleted.id, 'no-such-project']) {
        const res = await wb.api(ann, 'POST', '/whiteboard', { workspaceId, title: 'x', projectId });
        expect([projectId, res.status]).toEqual([projectId, 400]);
      }
      expect(await prisma.whiteboard.count({ where: { workspaceId } })).toBe(before);
      expect(await prisma.whiteboard.count({ where: { projectId: foreign.id } })).toBe(0);

      const ok = await wb.api(ann, 'POST', '/whiteboard', { workspaceId, title: '專案白板', projectId: mine.id });
      expect(ok).toMatchObject({ status: 201, body: { projectId: mine.id } });
    });

    it('同工作空間的任何人都可以改名、刪除；刪除後列表沒有、打不開，資料還留著', async () => {
      const board = await newBoard('舊名字');
      const renamed = await wb.api(bob, 'PUT', `/whiteboard/${board.id}`, { title: '新名字' });
      expect(renamed).toMatchObject({ status: 200, body: { id: board.id, title: '新名字' } });
      expect((await wb.api(bob, 'PUT', `/whiteboard/${board.id}`, { title: '' })).status).toBe(400);
      expect((await wb.api(bob, 'PUT', `/whiteboard/${board.id}`, { workspaceId: 'x' })).status).toBe(400);

      expect((await wb.api(bob, 'DELETE', `/whiteboard/${board.id}`)).status).toBe(200);
      expect(await boardInList(board.id)).toBeUndefined();
      expect((await wb.api(ann, 'GET', `/whiteboard/${board.id}`)).status).toBe(404);
      const row = await prisma.whiteboard.findUniqueOrThrow({ where: { id: board.id } });
      expect(row.deletedAt).not.toBeNull();
    });
  });

  it('不是工作空間成員：每一個接口都是 403；沒登入是 401', async () => {
    const board = await newBoard();
    const [page] = await listPages(board.id);
    const at = `/whiteboard/${board.id}`;
    const image = { id: 'img1', mimeType: 'image/png', dataURL: `data:image/png;base64,${PNG.toString('base64')}`, created: 1 };
    await wb.api(ann, 'PUT', `${at}/images/img1`, image);

    const calls: Array<[string, string, unknown?]> = [
      ['POST', '/whiteboard', { workspaceId, title: 'x' }],
      ['GET', `/whiteboard/workspace/${workspaceId}`],
      ['GET', at],
      ['PUT', at, { title: 'x' }],
      ['DELETE', at],
      ['GET', `${at}/pages`],
      ['POST', `${at}/pages`, { format: 'excalidraw' }],
      ['PATCH', `${at}/pages/reorder`, { orderedIds: [page.id] }],
      ['GET', `${at}/pages/${page.id}`],
      ['PUT', `${at}/pages/${page.id}`, { elements: [rect('intruder')] }],
      ['DELETE', `${at}/pages/${page.id}`],
      ['PUT', `${at}/images/img2`, { ...image, id: 'img2' }],
      ['GET', `${at}/images/img1`],
      ['PUT', `${at}/pages/${page.id}/thumbnail`, { thumbnail: PNG.toString('base64') }],
    ];
    for (const [method, path, body] of calls) {
      expect([method, path, (await wb.api(outsider, method, path, body)).status]).toEqual([method, path, 403]);
      expect([method, path, (await wb.api(null, method, path, body)).status]).toEqual([method, path, 401]);
    }
    // 上面的呼叫什麼都沒有改到
    expect(await boardInList(board.id)).toMatchObject({ title: '測試', pageCount: 1, thumbnailUrl: null });
    expect(await storedElements(prisma, page.id)).toEqual([]);
    expect([...wb.storage.objects.keys()].filter((key) => key.includes(board.id))).toHaveLength(1);
  });

  describe('頁面', () => {
    it('新增頁接在最後；沒指定格式是 pencilkit；不認識的格式 400', async () => {
      const { id } = await newBoard();
      const at = `/whiteboard/${id}/pages`;
      expect((await wb.api(ann, 'POST', at)).body).toMatchObject({ position: 1, format: 'pencilkit' });
      expect((await wb.api(ann, 'POST', at, { format: 'excalidraw' })).body).toMatchObject({
        position: 2,
        format: 'excalidraw',
      });
      expect((await wb.api(ann, 'POST', at, { format: 'tldraw' })).status).toBe(400);
      expect((await listPages(id)).map((p) => p.position)).toEqual([0, 1, 2]);
    });

    it('很多人同時新增頁 → 位置不會重複', async () => {
      const { id } = await newBoard();
      await Promise.all(
        Array.from({ length: 8 }, () => wb.api(ann, 'POST', `/whiteboard/${id}/pages`, { format: 'excalidraw' })),
      );
      expect((await listPages(id)).map((p) => p.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    });

    it('白板沒有頁時打開就補一頁；很多人同時打開也只補一頁', async () => {
      const board = await prisma.whiteboard.create({ data: { workspaceId, title: '沒有頁的舊白板' } });
      const opened = await Promise.all(Array.from({ length: 8 }, () => listPages(board.id)));
      expect(new Set(opened.map((pages) => pages.map((p) => p.id).join())).size).toBe(1);
      expect(opened[0]).toMatchObject([{ position: 0, format: 'excalidraw' }]);
    });

    it('重排：要剛好是現存的全部頁面，少一個、重複都拒絕', async () => {
      const { id } = await newBoard();
      await wb.api(ann, 'POST', `/whiteboard/${id}/pages`);
      await wb.api(ann, 'POST', `/whiteboard/${id}/pages`);
      const [a, b, c] = (await listPages(id)).map((p) => p.id);
      const reorder = (orderedIds: unknown) => wb.api(ann, 'PATCH', `/whiteboard/${id}/pages/reorder`, { orderedIds });
      expect((await reorder([a, b])).status).toBe(404);
      expect((await reorder([a, b, b])).status).toBe(404);
      expect((await reorder('abc')).status).toBe(400);
      expect(await reorder([c, a, b])).toMatchObject({ status: 200, body: { count: 3 } });
      expect((await listPages(id)).map((p) => p.id)).toEqual([c, a, b]);
    });

    it('刪除頁：清單沒有、打不開；內容還在資料庫裡', async () => {
      const { id } = await newBoard();
      const [page] = await listPages(id);
      await wb.api(ann, 'PUT', `/whiteboard/${id}/pages/${page.id}`, { elements: [rect('kept')] });
      expect((await wb.api(ann, 'DELETE', `/whiteboard/${id}/pages/${page.id}`)).status).toBe(200);
      expect((await wb.api(ann, 'GET', `/whiteboard/${id}/pages/${page.id}`)).status).toBe(404);
      expect((await wb.api(ann, 'GET', `/whiteboard/${id}/pages/never-existed`)).status).toBe(404);
      expect((await wb.api(ann, 'PUT', `/whiteboard/${id}/pages/${page.id}`, { elements: [] })).status).toBe(404);
      expect((await listPages(id)).map((p) => p.id)).not.toContain(page.id);
      expect(await storedElements(prisma, page.id)).toEqual([rect('kept')]);
    });

    it('iPad 筆跡（pencilkit）維持整份覆寫，讀回來一個位元組都不差', async () => {
      const { id } = await newBoard();
      const page = (await wb.api(ann, 'POST', `/whiteboard/${id}/pages`)).body;
      const at = `/whiteboard/${id}/pages/${page.id}`;
      expect((await wb.api(ann, 'GET', at)).body).toEqual({ id: page.id, position: 1, format: 'pencilkit', drawing: null });
      await wb.api(ann, 'PUT', at, { drawing: base64('FIRST INK') });
      expect((await wb.api(bob, 'PUT', at, { drawing: base64('SECOND') })).status).toBe(200);
      expect((await wb.api(ann, 'GET', at)).body.drawing).toBe(base64('SECOND'));
      expect((await wb.api(ann, 'PUT', at, {})).status).toBe(400);
    });

    it('多人畫布的 PUT 內容看不懂 → 400，原本的內容還在', async () => {
      const { id } = await newBoard();
      const [page] = await listPages(id);
      const at = `/whiteboard/${id}/pages/${page.id}`;
      await wb.api(ann, 'PUT', at, { elements: [rect('kept')] });
      for (const body of [{}, { drawing: base64('not json') }, { drawing: base64('{"a":1}') }, { elements: 'x' }]) {
        expect((await wb.api(ann, 'PUT', at, body)).status).toBe(400);
      }
      expect(await storedElements(prisma, page.id)).toEqual([rect('kept')]);
    });
  });

  describe('縮圖', () => {
    const thumbnail = PNG.toString('base64');

    it('存在固定位置、更新 thumbnailAt，不產生檔案列；網址不用登入就能開', async () => {
      const { id } = await newBoard();
      const [page] = await listPages(id);
      const at = `/whiteboard/${id}/pages/${page.id}`;
      for (let i = 0; i < 3; i++) {
        expect((await wb.api(ann, 'PUT', `${at}/thumbnail`, { thumbnail })).status).toBe(200);
      }
      await wb.api(ann, 'PUT', at, { elements: [rect('a')], thumbnail });
      expect(await prisma.file.count({ where: { workspaceId } })).toBe(0);
      expect([...wb.storage.objects.keys()].filter((key) => key.includes(id))).toHaveLength(1);

      const [{ thumbnailUrl }] = await listPages(id);
      await wb.api(ann, 'PUT', at, { elements: [rect('b')] }); // 沒帶縮圖 → 縮圖不動
      expect((await listPages(id))[0].thumbnailUrl).toBe(thumbnailUrl);
      expect(thumbnailUrl).toContain(`/whiteboard/${id}/pages/${page.id}/thumbnail?exp=`);
      expect((await boardInList(id)).thumbnailUrl).toBe(thumbnailUrl);
      const res = await fetch(`${wb.origin}/api${thumbnailUrl}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    });

    it('換了縮圖，網址就不同（瀏覽器才不會一直顯示舊的）', async () => {
      const { id } = await newBoard();
      const [page] = await listPages(id);
      const save = () => wb.api(ann, 'PUT', `/whiteboard/${id}/pages/${page.id}/thumbnail`, { thumbnail });
      await save();
      const [first] = await listPages(id);
      wb.clock.offsetMs = 1000;
      await save();
      const [second] = await listPages(id);
      expect(second.thumbnailUrl).not.toBe(first.thumbnailUrl);
    });

    it('簽章錯、換成別頁、過期 → 403；頁面或白板刪除後 → 404', async () => {
      const { id } = await newBoard();
      const [page] = await listPages(id);
      const other = (await wb.api(ann, 'POST', `/whiteboard/${id}/pages`, { format: 'excalidraw' })).body;
      for (const pageId of [page.id, other.id]) {
        await wb.api(ann, 'PUT', `/whiteboard/${id}/pages/${pageId}/thumbnail`, { thumbnail });
      }
      const [{ thumbnailUrl }] = await listPages(id);
      const status = async (path: string) => (await fetch(`${wb.origin}/api${path}`)).status;
      expect(await status(thumbnailUrl!)).toBe(200);
      expect(await status(thumbnailUrl!.split('?')[0])).toBe(403);
      expect(await status(thumbnailUrl!.replace(/sig=[^&]+/, 'sig=AAAA'))).toBe(403);
      expect(await status(thumbnailUrl!.replace(page.id, other.id))).toBe(403);
      expect(await status(thumbnailUrl!.replace(/exp=\d+/, 'exp=99999999999'))).toBe(403);

      wb.clock.offsetMs = 13 * HOUR;
      expect(await status(thumbnailUrl!)).toBe(403);
      wb.clock.offsetMs = 0;

      const otherUrl = (await listPages(id))[1].thumbnailUrl!;
      await wb.api(ann, 'DELETE', `/whiteboard/${id}/pages/${page.id}`);
      expect(await status(thumbnailUrl!)).toBe(404);
      await wb.api(ann, 'DELETE', `/whiteboard/${id}`);
      expect(await status(otherUrl)).toBe(404);
    });

    it('不是 PNG 或太大 → 400', async () => {
      const { id } = await newBoard();
      const [page] = await listPages(id);
      const save = (value: unknown) =>
        wb.api(ann, 'PUT', `/whiteboard/${id}/pages/${page.id}/thumbnail`, { thumbnail: value });
      expect((await save(base64('<svg onload=alert(1)>'))).status).toBe(400);
      expect((await save(undefined)).status).toBe(400);
      expect((await save(Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]).toString('base64'))).status).toBe(400);
      expect((await listPages(id))[0].thumbnailUrl).toBeNull();
    });

    it('儲存服務連不上時，內容照樣存進去（縮圖不連坐）', async () => {
      const { id } = await newBoard();
      const [page] = await listPages(id);
      const ink = (await wb.api(ann, 'POST', `/whiteboard/${id}/pages`)).body;
      wb.storage.down = true;
      const canvas = await wb.api(ann, 'PUT', `/whiteboard/${id}/pages/${page.id}`, { elements: [rect('a')], thumbnail });
      const pencil = await wb.api(ann, 'PUT', `/whiteboard/${id}/pages/${ink.id}`, { drawing: base64('INK'), thumbnail });
      expect([canvas.status, pencil.status]).toEqual([200, 200]);
      expect(await storedElements(prisma, page.id)).toEqual([rect('a')]);
      expect((await wb.api(ann, 'GET', `/whiteboard/${id}/pages/${ink.id}`)).body.drawing).toBe(base64('INK'));
      expect((await listPages(id)).map((p) => p.thumbnailUrl)).toEqual([null, null]);
    });

    it('以前的縮圖（一般檔案）還沒重新產生之前照樣顯示', async () => {
      const { id } = await newBoard();
      const [page] = await listPages(id);
      await prisma.whiteboardPage.update({ where: { id: page.id }, data: { thumbnailId: 'old-file' } });
      expect((await listPages(id))[0].thumbnailUrl).toMatch(/^\/files\/old-file\/content\?exp=\d+&sig=/);
    });
  });

  describe('畫布裡的圖片', () => {
    const image = (id: string, over: object = {}) => ({
      id,
      mimeType: 'image/png',
      dataURL: `data:image/png;base64,${PNG.toString('base64')}`,
      created: 1735000000000,
      ...over,
    });

    it('上傳後別人讀得到，格式與上傳時相同；不會出現在檔案庫', async () => {
      const { id } = await newBoard();
      const at = `/whiteboard/${id}/images/abc123`;
      const missing = await wb.api(bob, 'GET', at);
      expect(missing.status).toBe(404);
      // 還沒上傳完的 404 不可以被瀏覽器記住，否則之後永遠拿不到
      expect(missing.headers.get('cache-control')).toBeNull();

      expect(await wb.api(ann, 'PUT', at, image('abc123'))).toMatchObject({ status: 200, body: { id: 'abc123' } });
      const loaded = await wb.api(bob, 'GET', at);
      expect(loaded.status).toBe(200);
      expect(loaded.body).toEqual(image('abc123'));
      expect(loaded.headers.get('cache-control')).toContain('immutable');
      expect(await prisma.file.count({ where: { workspaceId } })).toBe(0);
    });

    it('瀏覽器縮小過的 avif：標示還是 avif、內容其實是 PNG → 照收', async () => {
      const { id } = await newBoard();
      const avif = image('shrunk', { mimeType: 'image/avif', dataURL: `data:image/avif;base64,${PNG.toString('base64')}` });
      expect((await wb.api(ann, 'PUT', `/whiteboard/${id}/images/shrunk`, avif)).status).toBe(200);
      expect((await wb.api(bob, 'GET', `/whiteboard/${id}/images/shrunk`)).body).toEqual(avif);
    });

    it('同一個 id 已經有圖就不再覆寫', async () => {
      const { id } = await newBoard();
      const at = `/whiteboard/${id}/images/same`;
      await wb.api(ann, 'PUT', at, image('same'));
      expect((await wb.api(bob, 'PUT', at, image('same', { created: 5 }))).status).toBe(200);
      expect((await wb.api(ann, 'GET', at)).body.created).toBe(1735000000000);
    });

    it.each<[string, string, object]>([
      ['內容的 id 跟網址不同', 'img', image('other')],
      ['不是圖片格式', 'img', image('img', { mimeType: 'text/html', dataURL: `data:text/html;base64,${base64('<b>')}` })],
      ['說是圖片，內容不是', 'img', image('img', { dataURL: `data:image/png;base64,${base64('<script>')}` })],
      ['格式跟內容的標頭不一致', 'img', image('img', { mimeType: 'image/gif' })],
      ['不是 base64 的 data URL', 'img', image('img', { dataURL: 'https://example.com/a.png' })],
      ['超過 5 MB', 'img', image('img', {
        dataURL: `data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]).toString('base64')}`,
      })],
      ['id 想跳出資料夾', '..%2F..%2Fsecret', image('../../secret')],
    ])('%s → 400，什麼都不存', async (_name, fileId, body) => {
      const { id } = await newBoard();
      expect((await wb.api(ann, 'PUT', `/whiteboard/${id}/images/${fileId}`, body)).status).toBe(400);
      expect([...wb.storage.objects.keys()].filter((key) => key.includes(id))).toEqual([]);
    });

    it('別的白板的圖片拿不到；儲存服務連不上回 503（前端會重試）', async () => {
      const mine = await newBoard();
      const other = await newBoard();
      await wb.api(ann, 'PUT', `/whiteboard/${mine.id}/images/abc`, image('abc'));
      expect((await wb.api(ann, 'GET', `/whiteboard/${other.id}/images/abc`)).status).toBe(404);
      wb.storage.down = true;
      expect((await wb.api(ann, 'PUT', `/whiteboard/${mine.id}/images/new`, image('new'))).status).toBe(503);
    });
  });

  describe('舊畫布（whiteboards.data.canvasItems）', () => {
    const items = [
      { id: '1', type: 'rect', x: 10, y: 20, w: 100, h: 50, color: 0xffff0000, strokeWidth: 2 },
      { id: '1', type: 'path', points: [[0, 0], [5, 5], [10, 0]], color: 0xff000000, strokeWidth: 4 },
      { id: '2', type: 'sticky', x: 0, y: 0, text: '便利貼', bgColor: 0xfffff9c4, color: 0xff111111, strokeWidth: 1 },
    ];

    it('第一次打開時轉成一頁，同時打開也只轉一次；原始資料留著、更新時間不變', async () => {
      const board = await prisma.whiteboard.create({
        data: { workspaceId, title: '舊畫布', data: { canvasItems: items, yjs: 'keep-me' } },
      });
      const opened = await Promise.all(Array.from({ length: 6 }, () => listPages(board.id)));
      for (const pages of opened) expect(pages).toHaveLength(1);
      const elements = await storedElements(prisma, opened[0][0].id);
      expect(elements.map((el) => el.type)).toEqual(['rectangle', 'freedraw', 'rectangle', 'text']);

      const row = await prisma.whiteboard.findUniqueOrThrow({ where: { id: board.id } });
      expect(row.data).toEqual({ canvasItems: items, yjs: 'keep-me', canvasConvertedAt: expect.any(String) });
      expect(row.updatedAt).toEqual(board.updatedAt);
    });

    it('白板已經有頁 → 轉出來的接在最後，不動原本的頁；空的舊畫布不多建頁', async () => {
      const withPage = await prisma.whiteboard.create({
        data: { workspaceId, title: 'a', data: { canvasItems: items }, pages: { create: { position: 0, format: 'excalidraw' } } },
        include: { pages: true },
      });
      const pages = await listPages(withPage.id);
      expect(pages).toHaveLength(2);
      expect(pages[0].id).toBe(withPage.pages[0].id);

      const empty = await prisma.whiteboard.create({ data: { workspaceId, title: 'b', data: { canvasItems: [] } } });
      expect(await listPages(empty.id)).toHaveLength(1);
      expect(await listPages(empty.id)).toHaveLength(1);
    });

    it('轉出來的頁可以直接多人編輯', async () => {
      const board = await prisma.whiteboard.create({ data: { workspaceId, title: '舊', data: { canvasItems: items } } });
      const [page] = await listPages(board.id);
      const canvas = await wb.openCanvas(bob, board.id, page.id);
      expect(canvas.state).toHaveLength(4);
      const moved: SceneElement = { ...canvas.state[0], version: 2, x: 999 };
      expect(await canvas.draw(moved)).toEqual({ ok: true });
      await wb.closeSockets();
    });
  });
});
