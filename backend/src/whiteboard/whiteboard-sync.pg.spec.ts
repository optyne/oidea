import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { rect } from './testing/elements';
import {
  TestCanvas,
  WhiteboardApp,
  eventually,
  sortById,
  startWhiteboardApp,
  storedElements,
} from './testing/whiteboard-app';
import { SceneElement } from './scene-element';

/**
 * 多人同步（spec §6.2）：真的 Nest 應用程式、真的 socket.io、真的 Postgres。
 * 存檔間隔刻意設得很長：測試裡看到資料庫有內容，靠的是「最後一個人離開」「關機」「PUT」立刻寫，
 * 不是剛好等到定時存檔（定時存檔在 page-rooms.pg.spec.ts）。
 */
describePg('白板多人同步（真的 socket.io 與 Postgres）', (prisma) => {
  let wb: WhiteboardApp;
  let workspaceId: string;
  let u: Record<'ann' | 'bob' | 'cat' | 'leaver', string>;
  let outsider: string;

  beforeAll(async () => {
    const seeded = await seedWorkspace(prisma, ['ann', 'bob', 'cat', 'leaver']);
    workspaceId = seeded.workspaceId;
    u = seeded.users;
    outsider = await seedUser(prisma, 'outsider');
    wb = await startWhiteboardApp(prisma, { saveDelayMs: 60_000, saveMaxDelayMs: 60_000, accessCheckMs: 100 });
  });

  afterEach(async () => {
    await wb.closeSockets();
  });

  afterAll(async () => {
    await wb.app.close();
  });

  /** 建一個白板，回第一頁的 id。 */
  const newBoard = async () => {
    const board = await wb.api(u.ann, 'POST', '/whiteboard', { workspaceId, title: '測試' });
    expect(board.status).toBe(201);
    const pages = await wb.api(u.ann, 'GET', `/whiteboard/${board.body.id}/pages`);
    return { boardId: board.body.id as string, pageId: pages.body[0].id as string };
  };

  /** 伺服器現在的內容（不經過資料庫）。 */
  const serverElements = async (boardId: string, pageId: string): Promise<SceneElement[]> => {
    const page = await wb.api(u.ann, 'GET', `/whiteboard/${boardId}/pages/${pageId}`);
    return page.body.drawing
      ? sortById(JSON.parse(Buffer.from(page.body.drawing, 'base64').toString('utf8')).elements)
      : [];
  };

  /** 所有畫布、伺服器、（大家離開之後的）資料庫，內容完全相同。 */
  const expectConverged = async (canvases: TestCanvas[]) => {
    const { boardId, pageId } = canvases[0];
    const server = await serverElements(boardId, pageId);
    await eventually(() => {
      for (const canvas of canvases) expect(canvas.state).toEqual(server);
    });
    await wb.closeSockets();
    await eventually(async () => expect(await storedElements(prisma, pageId)).toEqual(server));
    return server;
  };

  describe('同時畫', () => {
    it('兩個人同時加不同的元素 → 兩邊、伺服器、資料庫完全一樣，一個都沒少', async () => {
      const { boardId, pageId } = await newBoard();
      const [ann, bob] = await Promise.all([
        wb.openCanvas(u.ann, boardId, pageId),
        wb.openCanvas(u.bob, boardId, pageId),
      ]);
      await Promise.all(
        Array.from({ length: 15 }, (_, i) => [
          ann.draw(rect(`ann-${i}`, { x: i, index: `a${i % 10}` })),
          bob.draw(rect(`bob-${i}`, { x: 500 + i, index: `b0${i % 10}` })),
        ]).flat(),
      );
      const final = await expectConverged([ann, bob]);
      expect(final).toHaveLength(30);
    });

    it('兩個人同時改同一個元素 → 收斂到同一個版本（版本一樣時 nonce 小的贏）', async () => {
      const { boardId, pageId } = await newBoard();
      const [ann, bob] = await Promise.all([
        wb.openCanvas(u.ann, boardId, pageId),
        wb.openCanvas(u.bob, boardId, pageId),
      ]);
      const ids = Array.from({ length: 10 }, (_, i) => `shared-${i}`);
      await ann.draw(...ids.map((id) => rect(id)));
      await eventually(() => expect(bob.state).toHaveLength(10));

      await Promise.all(
        ids.flatMap((id, i) => {
          const annWins = i % 2 === 0;
          const annEdit = rect(id, { x: 111, version: 2, versionNonce: annWins ? 5 : 9 });
          const bobEdit = rect(id, { x: 222, version: 2, versionNonce: annWins ? 9 : 5 });
          return [ann.draw(annEdit), bob.draw(bobEdit)];
        }),
      );
      const final = await expectConverged([ann, bob]);
      expect(final.map((el) => el.x)).toEqual(ids.map((_, i) => (i % 2 === 0 ? 111 : 222)));
    });

    it('三條連線各送很多批、順序打亂、重複送 → 最後都等於「每個元素最新的版本」', async () => {
      const { boardId, pageId } = await newBoard();
      const canvases = await Promise.all(
        [u.ann, u.bob, u.cat].map((userId) => wb.openCanvas(userId, boardId, pageId)),
      );
      // 固定種子的亂數，失敗時重跑得出同一組
      let seed = 20261225;
      const random = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        return Math.floor((seed / 2 ** 31) * n);
      };
      const expected = new Map<string, SceneElement>();
      const batches: Array<{ canvas: TestCanvas; batch: SceneElement[] }> = [];
      for (let i = 0; i < 90; i++) {
        const batch = Array.from({ length: 1 + random(5) }, () => {
          const id = `e${random(14)}`;
          const version = 1 + random(12);
          const versionNonce = random(1000);
          // 內容由版本決定：同一個版本與 nonce 就是同一筆改動
          const el = rect(id, { version, versionNonce, x: version, y: versionNonce, isDeleted: version % 4 === 0 });
          const best = expected.get(id);
          if (!best || version > best.version || (version === best.version && versionNonce < best.versionNonce)) {
            expected.set(id, el);
          }
          return el;
        });
        batches.push({ canvas: canvases[i % 3], batch });
        if (random(3) === 0) batches.push({ canvas: canvases[random(3)], batch }); // 重複送，甚至由別人再送一次
      }
      for (let i = batches.length - 1; i > 0; i--) {
        const j = random(i + 1);
        [batches[i], batches[j]] = [batches[j], batches[i]];
      }
      await Promise.all(batches.map(({ canvas, batch }) => canvas.draw(...batch)));

      const final = await expectConverged(canvases);
      expect(final).toEqual(sortById([...expected.values()]));
    });
  });

  describe('離線的人回來', () => {
    it('別人刪掉的不會復活；離線期間畫的新東西會補上來', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      const bob = await wb.openCanvas(u.bob, boardId, pageId);
      await ann.draw(rect('old'), rect('keep'));
      await eventually(() => expect(bob.state).toHaveLength(2));

      await bob.socket.close();
      await ann.draw(rect('old', { version: 2, isDeleted: true }));
      // 大家都離開、頁面從記憶體移除再載入，刪除標記也還在
      await ann.socket.close();
      await eventually(() => expect(wb.pages.rooms.size).toBe(0));

      const back = new TestCanvas(await wb.connect(u.bob), boardId, pageId);
      back.receive([...bob.state, rect('drawn-offline')]);
      const mine = [...back.elements.values()];
      expect((await back.join()).ok).toBe(true);
      await back.push(mine); // 帶著離線前的舊內容回來，全部再送一次

      const watcher = await wb.openCanvas(u.cat, boardId, pageId);
      const final = await expectConverged([back, watcher]);
      expect(final.map((el) => [el.id, el.isDeleted])).toEqual([
        ['drawn-offline', false],
        ['keep', false],
        ['old', true],
      ]);
    });

    it('伺服器版本比較新的元素在 ack 的 rejected 還給他', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      await ann.draw(rect('r', { version: 5, x: 50 }));
      const ack = await ann.push([rect('r', { version: 3, x: 30 }), rect('new')]);
      expect(ack).toEqual({ ok: true, rejected: [rect('r', { version: 5, x: 50 })] });
    });
  });

  describe('不掉東西', () => {
    it('最後一個人離開 → 立刻寫進資料庫，並從記憶體移除', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      const bob = await wb.openCanvas(u.bob, boardId, pageId);
      await ann.draw(rect('a'));
      await ann.socket.close();
      await bob.draw(rect('b'));
      expect(await storedElements(prisma, pageId)).toEqual([]);

      await expect(bob.socket.emit('leavePage', { pageId })).resolves.toEqual({ ok: true });
      await eventually(async () => {
        expect((await storedElements(prisma, pageId)).map((el) => el.id)).toEqual(['a', 'b']);
        expect(wb.pages.rooms.size).toBe(0);
      });
    });

    it('送出改動後馬上關掉分頁（還沒等到回應）→ 那一筆照樣存進去', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      ann.socket.send('pageUpdate', { pageId, elements: [rect('last-words')] });
      await ann.socket.close();
      await eventually(async () =>
        expect((await storedElements(prisma, pageId)).map((el) => el.id)).toEqual(['last-words']),
      );
    });

    it('後端正常關機 → 還沒寫的內容全部寫進資料庫', async () => {
      const other = await startWhiteboardApp(prisma, { saveDelayMs: 60_000, saveMaxDelayMs: 60_000 });
      const boards = await Promise.all([newBoard(), newBoard()]);
      for (const { boardId, pageId } of boards) {
        const canvas = await other.openCanvas(u.ann, boardId, pageId);
        await canvas.draw(rect('unsaved'));
        expect(await storedElements(prisma, pageId)).toEqual([]);
      }
      // 資料庫連線關掉之前就要寫完；等分頁斷線才寫會來不及
      await other.closeAndCheck(async () => {
        for (const { pageId } of boards) {
          expect((await storedElements(prisma, pageId)).map((el) => el.id)).toEqual(['unsaved']);
        }
      });
    });

    it('PUT excalidraw 頁是合併：不會蓋掉別人剛畫的，也會馬上出現在別人的畫布', async () => {
      const { boardId, pageId } = await newBoard();
      const bob = await wb.openCanvas(u.bob, boardId, pageId);
      await bob.draw(rect('bob-just-drew', { version: 3 }));

      // ann 手上的是舊內容：沒有 bob 剛畫的，自己多一個
      const scene = { type: 'excalidraw', version: 2, elements: [rect('ann-new')] };
      const put = await wb.api(u.ann, 'PUT', `/whiteboard/${boardId}/pages/${pageId}`, {
        drawing: Buffer.from(JSON.stringify(scene)).toString('base64'),
      });
      expect(put.status).toBe(200);
      expect((await storedElements(prisma, pageId)).map((el) => el.id)).toEqual(['ann-new', 'bob-just-drew']);
      await eventually(() => expect(bob.elements.has('ann-new')).toBe(true));

      // 也可以直接給 elements；比較舊的不會蓋過新的，並在 rejected 還回來
      const second = await wb.api(u.ann, 'PUT', `/whiteboard/${boardId}/pages/${pageId}`, {
        elements: [rect('bob-just-drew', { version: 2, x: 999 }), rect('big-one')],
      });
      expect(second.body.rejected.map((el: SceneElement) => [el.id, el.version])).toEqual([['bob-just-drew', 3]]);
      expect((await storedElements(prisma, pageId)).map((el) => [el.id, el.x])).toEqual([
        ['ann-new', 0],
        ['big-one', 0],
        ['bob-just-drew', 0],
      ]);
    });
  });

  describe('權限', () => {
    it('不是工作空間成員：joinPage 被擋，也收不到任何內容', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      await ann.draw(rect('secret'));
      const socket = await wb.connect(outsider);
      const ack = await socket.emit('joinPage', { boardId, pageId });
      expect(ack).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(ack.elements).toBeUndefined();

      // 沒有加入就直接送：不收、不轉給別人
      expect(await socket.emit('pageUpdate', { pageId, elements: [rect('intruder')] })).toMatchObject({
        ok: false,
        error: { code: 'forbidden' },
      });
      socket.send('pagePointer', { pageId, pointer: { x: 1, y: 1, tool: 'pointer' }, button: 'up' });
      await ann.draw(rect('after'));
      expect((await serverElements(boardId, pageId)).map((el) => el.id)).toEqual(['after', 'secret']);
      expect(socket.received('pageUpdate')).toEqual([]);
      expect(ann.socket.received('pageUpdate')).toEqual([]);
      expect(ann.socket.received('pagePointer')).toEqual([]);
    });

    it('頁屬於別的白板、不存在、參數不對 → 拒絕', async () => {
      const mine = await newBoard();
      const other = await newBoard();
      const socket = await wb.connect(u.ann);
      const code = async (payload: unknown) => (await socket.emit('joinPage', payload)).error?.code;
      expect(await code({ boardId: mine.boardId, pageId: other.pageId })).toBe('not_found');
      expect(await code({ boardId: 'nope', pageId: mine.pageId })).toBe('not_found');
      expect(await code({ boardId: mine.boardId, pageId: 'nope' })).toBe('not_found');
      expect(await code({ boardId: 5, pageId: mine.pageId })).toBe('bad_request');
      expect(await code(null)).toBe('bad_request');
      expect(wb.pages.rooms.size).toBe(0);
    });

    it('加入後被移出工作空間 → 立刻不能再改，並在短時間內被請出去、收不到之後的內容', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      const leaver = await wb.openCanvas(u.leaver, boardId, pageId);
      await leaver.draw(rect('before'));
      await eventually(() => expect(ann.elements.has('before')).toBe(true));

      const where = { workspaceId_userId: { workspaceId, userId: u.leaver } };
      const membership = await prisma.workspaceMember.delete({ where });
      try {
        const ack = await leaver.push([rect('after-removal')]);
        expect(ack).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        await eventually(() => expect(leaver.socket.received('pageRemoved')).toEqual([{ pageId }]));
        const seen = leaver.socket.received('pageUpdate').length;
        await ann.draw(rect('confidential'));
        expect((await serverElements(boardId, pageId)).map((el) => el.id)).toEqual(['before', 'confidential']);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(leaver.socket.received('pageUpdate')).toHaveLength(seen);
        // 名單上也沒有他了
        expect(ann.socket.received('pageCollaborators').at(-1).collaborators).toHaveLength(1);
      } finally {
        await prisma.workspaceMember.create({ data: membership });
      }
    });

    it('頁面被刪除 → 正在看的人收到 pageRemoved，之後不能再改；還沒寫的內容仍寫進資料庫（救得回來）', async () => {
      const { boardId, pageId } = await newBoard();
      const bob = await wb.openCanvas(u.bob, boardId, pageId);
      await bob.draw(rect('unsaved'));
      expect((await wb.api(u.ann, 'DELETE', `/whiteboard/${boardId}/pages/${pageId}`)).status).toBe(200);
      await eventually(() => expect(bob.socket.received('pageRemoved')).toEqual([{ pageId }]));
      expect(await bob.push([rect('too-late')])).toMatchObject({ ok: false });
      expect(await bob.join()).toMatchObject({ ok: false, error: { code: 'not_found' } });
      await eventually(async () =>
        expect((await storedElements(prisma, pageId)).map((el) => el.id)).toEqual(['unsaved']),
      );
    });

    it('整個白板被刪除 → 正在看任何一頁的人都收到 pageRemoved', async () => {
      const { boardId, pageId } = await newBoard();
      const bob = await wb.openCanvas(u.bob, boardId, pageId);
      expect((await wb.api(u.ann, 'DELETE', `/whiteboard/${boardId}`)).status).toBe(200);
      await eventually(() => expect(bob.socket.received('pageRemoved')).toEqual([{ pageId }]));
      expect(await bob.join()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    });
  });

  describe('壞資料', () => {
    // 用文字組出來：物件字面值寫 __proto__ 不會變成一般的鍵
    const withProto = JSON.parse(
      JSON.stringify(rect('polluted')).replace('{', '{"__proto__":{"isAdmin":true},'),
    ) as unknown;
    const { id: _id, ...noId } = rect('x');

    it.each<[string, string | null, unknown]>([
      ['缺 id', null, noId],
      ['id 是 __proto__', null, rect('__proto__')],
      ['id 是 constructor', null, rect('constructor')],
      ['欄位裡有 __proto__', 'polluted', withProto],
      ['版本不是數字', 'bad', rect('bad', { version: '9' })],
      ['版本是 null', 'bad', rect('bad', { version: null })],
      ['nonce 不是數字', 'bad', rect('bad', { versionNonce: {} })],
      ['座標不是數字', 'bad', rect('bad', { x: 'left' })],
      ['不認識的種類', 'bad', rect('bad', { type: 'script' })],
      ['線的點不是陣列', 'bad', rect('bad', { type: 'line', points: 'oops' })],
      ['順序鍵不合規則', 'bad', rect('bad', { index: 'zzz!' })],
      ['不是物件', null, 'hello'],
      ['null', null, null],
    ])('%s → 不收、不轉給別人，同一批裡好的照收', async (_name, id, bad) => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      const bob = await wb.openCanvas(u.bob, boardId, pageId);
      const ack = await ann.push([bad, rect('good')]);
      expect(ack).toEqual({ ok: true, refused: [{ id, reason: 'invalid' }] });
      await eventually(() => expect(bob.socket.received('pageUpdate')).toHaveLength(1));
      expect(bob.socket.received('pageUpdate')[0].elements).toEqual([rect('good')]);
      await wb.closeSockets();
      await eventually(async () => expect(await storedElements(prisma, pageId)).toEqual([rect('good')]));
    });

    it('elements 不是陣列、太多個 → bad_request，頁面照常可用', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      const code = async (elements: unknown) =>
        (await ann.socket.emit('pageUpdate', { pageId, elements })).error?.code;
      expect(await code({ length: 1 })).toBe('bad_request');
      expect(await code(undefined)).toBe('bad_request');
      expect(await code(Array(10_001).fill(0))).toBe('bad_request');
      expect(await ann.push([rect('ok')])).toEqual({ ok: true });
    });

    it('超大的元素走 PUT 也不收，其他的照收', async () => {
      const { boardId, pageId } = await newBoard();
      const huge = rect('huge', { type: 'text', text: 'x'.repeat(5 * 1024 * 1024) });
      const put = await wb.api(u.ann, 'PUT', `/whiteboard/${boardId}/pages/${pageId}`, {
        elements: [huge, rect('small')],
      });
      expect(put.status).toBe(200);
      expect(put.body.refused).toEqual([{ id: 'huge', reason: 'too_large' }]);
      expect((await storedElements(prisma, pageId)).map((el) => el.id)).toEqual(['small']);
    });
  });

  describe('在線名單與游標', () => {
    it('加入、離開時大家都收到最新名單；ack 裡也有', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = new TestCanvas(await wb.connect(u.ann), boardId, pageId);
      const first = await ann.join();
      expect(first.collaborators).toEqual([{ socketId: ann.socket.id, userId: u.ann, displayName: 'ann' }]);
      const bob = await wb.openCanvas(u.bob, boardId, pageId);
      await eventually(() =>
        expect(ann.socket.received('pageCollaborators').at(-1)).toEqual({
          pageId,
          collaborators: [
            { socketId: ann.socket.id, userId: u.ann, displayName: 'ann' },
            { socketId: bob.socket.id, userId: u.bob, displayName: 'bob' },
          ],
        }),
      );
      await bob.socket.close();
      await eventually(() =>
        expect(ann.socket.received('pageCollaborators').at(-1).collaborators).toHaveLength(1),
      );
    });

    it('游標轉給同一頁的其他人，名字由後端填；內容不對的丟掉', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      const bob = await wb.openCanvas(u.bob, boardId, pageId);
      ann.socket.send('pagePointer', { pageId, pointer: { x: 'NaN', y: 2 }, button: 'up' });
      ann.socket.send('pagePointer', {
        pageId,
        pointer: { x: 1.5, y: 2, tool: 'laser', extra: '<img>' },
        button: 'down',
        selectedElementIds: { r1: true },
        displayName: '假冒的名字',
        userId: u.cat,
      });
      await eventually(() => expect(bob.socket.received('pagePointer')).toHaveLength(1));
      expect(bob.socket.received('pagePointer')[0]).toEqual({
        pageId,
        socketId: ann.socket.id,
        userId: u.ann,
        displayName: 'ann',
        pointer: { x: 1.5, y: 2, tool: 'laser' },
        button: 'down',
        selectedElementIds: { r1: true },
      });
      expect(ann.socket.received('pagePointer')).toEqual([]);
    });

    it('等待加入的期間就離開或斷線 → 名單上不會多一個不存在的人', async () => {
      const { boardId, pageId } = await newBoard();
      const ann = await wb.openCanvas(u.ann, boardId, pageId);
      for (let i = 0; i < 5; i++) {
        const bob = await wb.connect(u.bob);
        bob.send('joinPage', { boardId, pageId });
        if (i % 2 === 0) await bob.close();
        else await bob.emit('leavePage', { pageId });
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      const { collaborators } = await ann.join();
      expect(collaborators.map((c: { userId: string }) => c.userId)).toEqual([u.ann]);
    });
  });
});
