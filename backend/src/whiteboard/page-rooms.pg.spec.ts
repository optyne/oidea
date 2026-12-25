import { PrismaClient } from '@prisma/client';
import { FakeClock, SystemClock } from '../common/clock';
import { describePg, pgUrl, seedWorkspace } from '../common/testing/pg';
import { PageRooms, PageRoomsOptions } from './page-rooms';
import { TOMBSTONE_TTL_MS } from './scene';
import { rect } from './testing/elements';
import { eventually, storedElements } from './testing/whiteboard-app';

/** 頁面保管：載入一次、定時寫、失敗重試、寫到一半又有新改動、跟別的程序寫的內容合併。 */
describePg('PageRooms（真的 Postgres）', (prisma) => {
  let workspaceId: string;
  let ann: string;
  let bob: string;

  const LATER: PageRoomsOptions = { saveDelayMs: 60_000, saveMaxDelayMs: 60_000, retryMaxDelayMs: 60_000 };

  beforeAll(async () => {
    const seeded = await seedWorkspace(prisma, ['ann', 'bob']);
    workspaceId = seeded.workspaceId;
    ann = seeded.users.ann;
    bob = seeded.users.bob;
  });

  const newPage = async (data: { drawing?: Buffer<ArrayBuffer>; format?: string } = {}) => {
    const board = await prisma.whiteboard.create({
      data: { workspaceId, title: 't', pages: { create: { position: 0, format: 'excalidraw', ...data } } },
      include: { pages: true },
    });
    return { boardId: board.id, pageId: board.pages[0].id };
  };

  /** 一組保管員，記下它送出的廣播。 */
  const makeRooms = (options: PageRoomsOptions = LATER, db: PrismaClient = prisma, clock = new SystemClock()) => {
    const sent: Array<{ event: string; payload: any; except?: string }> = [];
    const evicted: string[] = [];
    const rooms = new PageRooms(
      db,
      clock,
      () => ({
        send: (_pageId, event, payload, except) => sent.push({ event, payload, except }),
        evict: (_pageId, socketId) => evicted.push(socketId),
      }),
      options,
    );
    const join = (page: { boardId: string; pageId: string }, socketId: string, userId = ann) =>
      rooms.join(page.boardId, page.pageId, { socketId, userId, displayName: socketId }, () => true);
    const update = (pageId: string, socketId: string, ...elements: unknown[]) =>
      rooms.update(pageId, socketId, elements, async () => undefined);
    return { rooms, sent, evicted, join, update };
  };

  /** 同一個資料庫，但可以讓「寫頁面」的交易失敗，或在 commit 之前停住。 */
  const interruptible = () => {
    const control = { failures: 0, attempts: 0, beforeCommit: async () => {} };
    const db = {
      whiteboard: prisma.whiteboard,
      whiteboardPage: prisma.whiteboardPage,
      workspaceMember: prisma.workspaceMember,
      $transaction: (job: (tx: unknown) => Promise<unknown>, options: object) => {
        control.attempts++;
        if (control.failures > 0) {
          control.failures--;
          return Promise.reject(new Error('database is down'));
        }
        return prisma.$transaction(async (tx) => {
          const result = await job(tx);
          await control.beforeCommit();
          return result;
        }, options);
      },
    } as unknown as PrismaClient;
    return { db, control };
  };

  const idsInDb = async (pageId: string) => (await storedElements(prisma, pageId)).map((el) => el.id);

  it('第一次載入同時有很多人進來，資料庫只讀一次，每個人都拿到同一份', async () => {
    const page = await newPage({
      drawing: Buffer.from(JSON.stringify({ type: 'excalidraw', version: 2, elements: [rect('a')] })),
    });
    const counting = new PrismaClient({ datasourceUrl: pgUrl, log: [{ emit: 'event', level: 'query' }] });
    let pageReads = 0;
    counting.$on('query', (e) => {
      if (/FROM "public"\."whiteboard_pages"/.test(e.query)) pageReads++;
    });
    try {
      const { rooms, join } = makeRooms(LATER, counting);
      const joined = await Promise.all(Array.from({ length: 20 }, (_, i) => join(page, `s${i}`)));
      expect(pageReads).toBe(1);
      for (const { elements } of joined) expect(elements).toEqual([rect('a')]);
      expect(joined.at(-1)!.collaborators).toHaveLength(20);
      await rooms.close();
    } finally {
      await counting.$disconnect();
    }
  });

  describe('什麼時候寫', () => {
    it('停手一段時間後自動寫進資料庫，不用等人離開；白板的更新時間也跟著變', async () => {
      const page = await newPage();
      const before = await prisma.whiteboard.findUniqueOrThrow({ where: { id: page.boardId } });
      const { rooms, join, update } = makeRooms({ saveDelayMs: 80, saveMaxDelayMs: 10_000 });
      await join(page, 's1');
      await update(page.pageId, 's1', rect('a'));
      expect(await idsInDb(page.pageId)).toEqual([]);
      await eventually(async () => expect(await idsInDb(page.pageId)).toEqual(['a']), 2000);
      await eventually(async () => {
        const after = await prisma.whiteboard.findUniqueOrThrow({ where: { id: page.boardId } });
        expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
      });
      await rooms.close();
    });

    it('一直有人在畫（永遠不停手）→ 到了最久間隔還是會寫', async () => {
      const page = await newPage();
      const { rooms, join, update } = makeRooms({ saveDelayMs: 300, saveMaxDelayMs: 600 });
      await join(page, 's1');
      const started = Date.now();
      let version = 0;
      let savedAfter = 0;
      while (!savedAfter && Date.now() - started < 4000) {
        await update(page.pageId, 's1', rect('busy', { version: ++version }));
        await new Promise((resolve) => setTimeout(resolve, 40));
        if ((await idsInDb(page.pageId)).length > 0) savedAfter = Date.now() - started;
      }
      expect(savedAfter).toBeGreaterThan(400);
      expect(savedAfter).toBeLessThan(2000);
      await rooms.close();
    });
  });

  describe('寫不進去', () => {
    it('資料庫暫時掛掉 → 內容留在記憶體、一直重試，恢復後寫進去；沒寫完不會從記憶體移除', async () => {
      const page = await newPage();
      const { db, control } = interruptible();
      control.failures = 3;
      const { rooms, join, update } = makeRooms({ saveDelayMs: 30, retryMaxDelayMs: 60 }, db);
      await join(page, 's1');
      await update(page.pageId, 's1', rect('precious'));
      rooms.leave(page.pageId, 's1'); // 最後一個人走了，第一次寫入就失敗
      expect(rooms.size).toBe(1);
      expect((await rooms.read(page.boardId, page.pageId)).map((el) => el.id)).toEqual(['precious']);
      await eventually(async () => expect(await idsInDb(page.pageId)).toEqual(['precious']));
      expect(control.attempts).toBe(4);
      await eventually(() => expect(rooms.size).toBe(0));
    });

    it('PUT 等寫進資料庫才回覆；寫不進去就報錯，但內容還留著', async () => {
      const page = await newPage();
      const { db, control } = interruptible();
      control.failures = 1;
      const { rooms } = makeRooms(LATER, db);
      await expect(rooms.mergeAndSave(page.boardId, page.pageId, [rect('a')])).rejects.toMatchObject({
        status: 503,
      });
      await rooms.mergeAndSave(page.boardId, page.pageId, [rect('b')]);
      expect(await idsInDb(page.pageId)).toEqual(['a', 'b']);
      await rooms.close();
    });
  });

  describe('寫到一半又有新改動', () => {
    it.each([
      ['最後一個人離開', (rooms: PageRooms, pageId: string) => rooms.leave(pageId, 's1')],
      ['關機', (rooms: PageRooms) => void rooms.close()],
    ])('%s時，正在寫的那一次之後才到的改動也寫進去', async (_name, finish) => {
      const page = await newPage();
      const { db, control } = interruptible();
      const { rooms, join, update } = makeRooms(LATER, db);
      await join(page, 's1');
      await update(page.pageId, 's1', rect('first'));

      let release!: () => void;
      const writing = new Promise<void>((resolve) => {
        control.beforeCommit = () => {
          resolve();
          control.beforeCommit = async () => {};
          return new Promise<void>((done) => (release = done));
        };
      });
      const put = rooms.mergeAndSave(page.boardId, page.pageId, []); // 觸發寫入，內容已經組好、停在 commit 前
      void put;
      await writing;
      await update(page.pageId, 's1', rect('during-write'));
      finish(rooms, page.pageId);
      release();
      await eventually(async () => expect(await idsInDb(page.pageId)).toEqual(['during-write', 'first']));
      await rooms.close();
    });
  });

  it('另一個程序寫過同一頁（換版時新舊後端短暫並存）→ 合併而不是蓋掉，並轉給正在看的人', async () => {
    const page = await newPage();
    const oldBackend = makeRooms();
    const newBackend = makeRooms();
    await oldBackend.join(page, 'old');
    await newBackend.join(page, 'new');
    await oldBackend.update(page.pageId, 'old', rect('from-old'), rect('both', { version: 2 }));
    await newBackend.update(page.pageId, 'new', rect('from-new'), rect('both', { version: 3 }));
    await oldBackend.rooms.close();
    await newBackend.rooms.close();
    const stored = await storedElements(prisma, page.pageId);
    expect(stored.map((el) => [el.id, el.version])).toEqual([
      ['both', 3],
      ['from-new', 1],
      ['from-old', 1],
    ]);
    expect(newBackend.sent.at(-1)).toEqual({
      event: 'pageUpdate',
      payload: { pageId: page.pageId, elements: [rect('from-old')] },
      except: undefined,
    });
  });

  it('改動送出後、後端還在確認身分時這個人就關掉視窗 → 那一筆照樣收下並寫進去', async () => {
    const page = await newPage();
    const { rooms, join } = makeRooms();
    await join(page, 's1');
    let confirm!: () => void;
    const confirmed = new Promise<void>((resolve) => (confirm = resolve));
    const update = rooms.update(page.pageId, 's1', [rect('last-words')], () => confirmed);
    rooms.leave(page.pageId, 's1');
    confirm();
    await expect(update).resolves.toMatchObject({ newer: [], refused: [] });
    await eventually(async () => expect(await idsInDb(page.pageId)).toEqual(['last-words']));
  });

  it('沒有加入這一頁、或已經離開的連線，不能送改動', async () => {
    const page = await newPage();
    const { rooms, join, update } = makeRooms();
    await join(page, 's1');
    await join(page, 's2', bob);
    rooms.leave(page.pageId, 's2');
    for (const socketId of ['s2', 'never-joined']) {
      await expect(update(page.pageId, socketId, rect('x'))).rejects.toMatchObject({ status: 403 });
    }
    expect(await rooms.read(page.boardId, page.pageId)).toEqual([]);
    await rooms.close();
  });

  it('關機開始之後不再收新的改動（收了也來不及寫）', async () => {
    const page = await newPage();
    const { rooms, join, update } = makeRooms();
    await join(page, 's1');
    const closing = rooms.close();
    await expect(update(page.pageId, 's1', rect('late'))).rejects.toMatchObject({ status: 503 });
    await expect(join(page, 's2')).rejects.toMatchObject({ status: 503 });
    await closing;
  });

  it('資料庫裡的內容看不懂 → 這一頁打不開，原本的內容不會被蓋掉', async () => {
    const page = await newPage({ drawing: Buffer.from('{"elements": broken') });
    const { rooms, join } = makeRooms();
    await expect(join(page, 's1')).rejects.toThrow();
    await expect(rooms.mergeAndSave(page.boardId, page.pageId, [rect('a')])).rejects.toThrow();
    expect(rooms.size).toBe(0);
    const row = await prisma.whiteboardPage.findUniqueOrThrow({ where: { id: page.pageId } });
    expect(Buffer.from(row.drawing!).toString()).toBe('{"elements": broken');
  });

  it('iPad 筆跡頁不能當多人畫布打開', async () => {
    const page = await newPage({ format: 'pencilkit', drawing: Buffer.from('PKDRAWING') });
    const { rooms, join } = makeRooms();
    await expect(join(page, 's1')).rejects.toMatchObject({ status: 400 });
    await expect(rooms.mergeAndSave(page.boardId, page.pageId, [rect('a')])).rejects.toMatchObject({ status: 400 });
    const row = await prisma.whiteboardPage.findUniqueOrThrow({ where: { id: page.pageId } });
    expect(Buffer.from(row.drawing!).toString()).toBe('PKDRAWING');
  });

  it('刪除標記保留 24 小時（頁面從記憶體移除再載入也算），之後才清掉', async () => {
    const page = await newPage();
    const clock = new FakeClock();
    const { rooms, join, update } = makeRooms(LATER, prisma, clock);
    const visit = async (...elements: unknown[]) => {
      const { elements: seen } = await join(page, 's1');
      const result = await update(page.pageId, 's1', ...elements);
      rooms.leave(page.pageId, 's1');
      await eventually(() => expect(rooms.size).toBe(0));
      return { seen: seen.map((el) => el.id), rejected: result.newer.map((el) => el.id) };
    };
    await visit(rect('gone', { version: 2, isDeleted: true }), rect('stays'));

    clock.advance(TOMBSTONE_TTL_MS - 1000);
    expect(await visit(rect('gone'))).toEqual({ seen: ['gone', 'stays'], rejected: ['gone'] });

    clock.advance(2000);
    expect(await visit()).toEqual({ seen: ['stays'], rejected: [] });
  });

  it('不再是工作空間成員的人：定期檢查時請出去，其他人留著', async () => {
    const page = await newPage();
    const { rooms, evicted, join } = makeRooms({ ...LATER, accessCheckMs: 50 });
    await join(page, 'ann-tab');
    await join(page, 'bob-tab', bob);
    const membership = await prisma.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId, userId: bob } },
    });
    try {
      await eventually(() => expect(evicted).toEqual(['bob-tab']));
      expect(rooms.member(page.pageId, 'ann-tab')).toBeDefined();
    } finally {
      await prisma.workspaceMember.create({ data: membership });
      await rooms.close();
    }
  });
});
