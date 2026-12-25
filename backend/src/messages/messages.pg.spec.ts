import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { describePg, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';
import { StorageService } from '../storage/storage.service';

/** 訊息的發送、讀取、編輯、刪除、表情與釘選（規格 §5.2）。通知見 message-notifier.pg.spec.ts。 */
describePg('訊息（真的 HTTP、socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma);
  let workspaceId: string;
  let u: Record<'owner' | 'ann' | 'bob' | 'cat', string>;
  let channelCount = 0;

  beforeAll(async () => {
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['owner', 'ann', 'bob', 'cat']));
  });
  afterAll(() => chat.stop());
  afterEach(() => chat.disconnectAll());

  /** ann 管理、bob 也在裡面的頻道；owner 與 cat 不在裡面。 */
  const makeChannel = async (type = 'private'): Promise<string> => {
    const name = `m${++channelCount}`;
    return (await chat.ok(u.ann, 'POST /channels', { workspaceId, name, type, memberIds: [u.bob] })).id;
  };
  const makeFile = (overrides: Partial<Prisma.FileUncheckedCreateInput> = {}) =>
    prisma.file.create({
      data: {
        workspaceId,
        uploaderId: u.ann,
        fileName: 'a.txt',
        fileType: 'text/plain',
        fileSize: 1,
        url: 'internal://x',
        objectKey: randomUUID(),
        ...overrides,
      },
    });
  const history = (channelId: string, query = ''): Promise<any[]> =>
    chat.ok(u.bob, `GET /messages/channel/${channelId}${query}`);
  const contents = (messages: any[]) => messages.map((m) => m.content);

  describe('發送', () => {
    it('同一個 clientId 同時送很多次：只有一則訊息、一次廣播、一次通知，全部成功並拿到同一則', async () => {
      const channelId = await makeChannel();
      const bob = await chat.connect(u.bob);
      const body = { channelId, clientId: randomUUID(), content: `@[bob](${u.bob}) 在嗎` };
      const results = await Promise.all(Array.from({ length: 6 }, () => chat.call(u.ann, 'POST /messages', body)));
      expect(results.filter((r) => r.status !== 201)).toEqual([]);
      const message = results[0].body;
      expect(message).toMatchObject(body);
      for (const r of results) expect(r.body).toEqual(message);
      expect(await chat.ok(u.ann, 'POST /messages', body)).toEqual(message);

      await bob.settle();
      expect(bob.of('newMessage')).toEqual([message]);
      expect(bob.of('notification')).toHaveLength(1);
      expect(await prisma.message.count({ where: { channelId } })).toBe(1);
      expect(await prisma.notification.count({ where: { link: { contains: message.id } } })).toBe(1);
    });

    it('clientId 只跟自己的比；沒帶就是每次都一則新的', async () => {
      const channelId = await makeChannel();
      const clientId = randomUUID();
      await Promise.all([
        chat.send(u.ann, channelId, 'same', { clientId }),
        chat.send(u.bob, channelId, 'same', { clientId }),
        chat.send(u.ann, channelId, 'same'),
        chat.send(u.ann, channelId, 'same'),
      ]);
      expect(await history(channelId)).toHaveLength(4);
    });

    it('同一批附件同時附到好幾則訊息：只有一則成功，其他整則不成立', async () => {
      const [here, there] = [await makeChannel(), await makeChannel()];
      for (let round = 0; round < 4; round++) {
        const files = [(await makeFile()).id, (await makeFile()).id];
        const results = await Promise.all(
          [here, there, here, there].map((channelId, i) =>
            chat.call(u.ann, 'POST /messages', {
              channelId,
              content: `round ${round}`,
              fileIds: i < 2 ? files : [...files].reverse(),
            }),
          ),
        );
        const [winner, ...others] = results.sort((a, b) => a.status - b.status);
        expect(winner.status).toBe(201);
        expect(winner.body.files.map((f: any) => f.id)).toEqual(files);
        for (const r of others) expect(r).toMatchObject({ status: 400, body: { code: 'invalid_files' } });
        const written = { channelId: { in: [here, there] }, content: `round ${round}` };
        expect(await prisma.message.count({ where: written })).toBe(1);
      }
    });

    it.each<[string, () => object | Promise<object>]>([
      ['別人上傳的', () => ({ uploaderId: u.bob })],
      ['在別的頻道分享的', async () => ({ channelId: await makeChannel() })],
      ['別的工作空間的', async () => ({ workspaceId: (await seedWorkspace(prisma, ['x'])).workspaceId })],
      ['已經附在別則訊息的', async () => ({ messageId: (await chat.send(u.ann, await makeChannel(), 'x')).id })],
      ['已刪除的', () => ({ deletedAt: new Date() })],
      ['系統自己產生的', () => ({ internal: true })],
    ])('附不上%s檔案：訊息不成立，其他附件也不會被佔用', async (_label, overrides) => {
      const channelId = await makeChannel();
      const good = await makeFile({ channelId });
      const bad = await makeFile(await overrides());
      const body = { channelId, content: 'x', fileIds: [good.id, bad.id] };
      expect(await chat.call(u.ann, 'POST /messages', body)).toMatchObject({
        status: 400,
        body: { code: 'invalid_files' },
      });
      expect(await history(channelId)).toEqual([]);
      expect(await prisma.file.findUnique({ where: { id: good.id } })).toEqual(good);
      expect(await prisma.file.findUnique({ where: { id: bad.id } })).toEqual(bad);
    });

    it('只有附件也能送，重複列出同一個檔案不算錯；什麼都沒有 → empty_message', async () => {
      const channelId = await makeChannel();
      const { id } = await makeFile();
      const sent = await chat.ok(u.ann, 'POST /messages', { channelId, type: 'file', fileIds: [id, id] });
      expect(sent).toMatchObject({ content: null, type: 'file', files: [{ id, messageId: sent.id, channelId }] });
      expect(await chat.call(u.ann, 'POST /messages', { channelId, content: ' \n ' })).toMatchObject({
        status: 400,
        body: { code: 'empty_message' },
      });
    });

    it('時間是現在；NUL 與切一半的表情符號不會變成 500', async () => {
      const sent = await chat.send(u.ann, await makeChannel(), 'a\0b\uD83D', { metadata: { note: '\uDE00\0' } });
      expect(sent).toMatchObject({ content: 'ab\uFFFD', metadata: { note: '\uFFFD' } });
      expect(Math.abs(Date.now() - Date.parse(sent.createdAt))).toBeLessThan(30_000);
    });

    it('回覆的對象要是同頻道、沒刪除的主訊息，否則 invalid_parent', async () => {
      const [channelId, other] = [await makeChannel(), await makeChannel()];
      const root = await chat.send(u.ann, channelId, 'root');
      const reply = await chat.send(u.bob, channelId, 'reply', { parentId: root.id });
      const elsewhere = await chat.send(u.ann, other, 'elsewhere');
      const gone = await chat.send(u.ann, channelId, 'gone');
      await chat.ok(u.ann, `DELETE /messages/${gone.id}`);
      for (const parentId of [reply.id, elsewhere.id, gone.id, 'no-such-message']) {
        const res = await chat.call(u.ann, 'POST /messages', { channelId, content: 'x', parentId });
        expect(res).toMatchObject({ status: 400, body: { code: 'invalid_parent' } });
      }
    });

    it('白板訊息：標題以資料庫為準；別的工作空間的、已刪除的、不存在的白板都不行', async () => {
      const channelId = await makeChannel();
      const makeBoard = (inWorkspace: string, deletedAt?: Date) =>
        prisma.whiteboard.create({ data: { workspaceId: inWorkspace, title: '流程圖', deletedAt } });
      const board = await makeBoard(workspaceId);
      const card = { channelId, type: 'whiteboard' };
      const metadata = { whiteboardId: board.id, title: '假的標題', extra: 1 };
      expect(await chat.ok(u.ann, 'POST /messages', { ...card, metadata })).toMatchObject({
        type: 'whiteboard',
        content: null,
        metadata: { whiteboardId: board.id, title: '流程圖' },
      });
      const foreign = await makeBoard((await seedWorkspace(prisma, ['x'])).workspaceId);
      const deleted = await makeBoard(workspaceId, new Date());
      for (const whiteboardId of [foreign.id, deleted.id, 'nope', { evil: 1 }, undefined]) {
        const res = await chat.call(u.ann, 'POST /messages', { ...card, metadata: { whiteboardId } });
        expect(res).toMatchObject({ status: 400, body: { code: 'invalid_whiteboard' } });
      }
    });

    it('看得到公開頻道但沒加入：可以讀，不能發言、按表情、釘選', async () => {
      const channelId = await makeChannel('public');
      const message = await chat.send(u.ann, channelId, 'hi');
      expect(await chat.ok(u.cat, `GET /messages/channel/${channelId}`)).toEqual([message]);
      const attempts: Array<[string, unknown?]> = [
        ['POST /messages', { channelId, content: 'x' }],
        ['POST /messages', { channelId, content: 'x', parentId: message.id }],
        [`POST /messages/${message.id}/reactions`, { emoji: '👍' }],
        [`PUT /messages/${message.id}/pin`],
        [`DELETE /messages/${message.id}`],
      ];
      for (const [route, body] of attempts) expect((await chat.call(u.cat, route, body)).status).toBe(403);
      expect(await chat.ok(u.cat, `GET /messages/${message.id}`)).toEqual(message);
    });
  });

  describe('讀取', () => {
    let channelId: string;
    /** '0'～'6'，舊到新。 */
    const m: any[] = [];
    const replies: any[] = [];
    let elsewhere: any;

    beforeAll(async () => {
      channelId = await makeChannel();
      for (let i = 0; i < 7; i++) m.push(await chat.send(u.ann, channelId, `${i}`));
      for (const text of ['r0', 'r1', 'r2', 'r3']) {
        replies.push(await chat.send(u.bob, channelId, text, { parentId: m[2].id }));
      }
      elsewhere = await chat.send(u.ann, await makeChannel(), '別的頻道');
    });

    it('主訊息新到舊；before 是更早的；around 前後各一半；給討論串回覆就用它的主訊息', async () => {
      expect(contents(await history(channelId))).toEqual(['6', '5', '4', '3', '2', '1', '0']);
      expect(contents(await history(channelId, '?limit=3'))).toEqual(['6', '5', '4']);
      expect(contents(await history(channelId, `?before=${m[4].id}&limit=2`))).toEqual(['3', '2']);
      expect(contents(await history(channelId, `?before=${replies[3].id}`))).toEqual(['1', '0']);
      expect(await history(channelId, `?before=${m[0].id}`)).toEqual([]);
      expect(contents(await history(channelId, `?around=${m[3].id}&limit=4`))).toEqual(['5', '4', '3', '2']);
      expect(contents(await history(channelId, `?around=${replies[0].id}&limit=1`))).toEqual(['2']);
      expect(contents(await history(channelId, `?cursor=${m[2].createdAt}`))).toEqual(['1', '0']);
      expect((await history(channelId))[4]).toMatchObject({ content: '2', _count: { replies: 4 } });
    });

    it('討論串舊到新；超過 limit 時給最近的，before 再往前翻', async () => {
      const thread = (query = '') => chat.ok(u.bob, `GET /messages/thread/${m[2].id}${query}`);
      expect(await thread()).toEqual(replies);
      expect(contents(await thread('?limit=2'))).toEqual(['r2', 'r3']);
      expect(contents(await thread(`?limit=2&before=${replies[2].id}`))).toEqual(['r0', 'r1']);
      expect(await thread(`?before=${m[5].id}`)).toEqual([]);
    });

    it.each(['0', '-5', 'abc', '1e9', '', '1.9', '99999999999999999999', '%00', '3&limit=4', '2&cursor=banana'])(
      'limit=%s 不會出錯',
      async (limit) => {
        const messages = await history(channelId, `?limit=${limit}`);
        expect(messages[0]).toMatchObject({ content: '6' });
        expect(await chat.ok(u.bob, `GET /messages/thread/${m[2].id}?limit=${limit}`)).not.toEqual([]);
      },
    );

    it('before／around 給別的頻道或不存在的訊息：不會出錯，也看不到別的頻道', async () => {
      for (const id of [elsewhere.id, 'no-such-message']) {
        expect(await history(channelId, `?before=${id}`)).toEqual([]);
        expect(contents(await history(channelId, `?around=${id}&limit=2`))).toEqual(['6', '5']);
        expect(await chat.ok(u.bob, `GET /messages/thread/${m[2].id}?before=${id}`)).toEqual([]);
      }
      expect((await history(channelId, '?before=a&before=b&around=%00'))[0]).toMatchObject({ content: '6' });
    });

    it('搜尋：不分大小寫、含討論串回覆；% _ \\ 是一般文字；不含刪除的與別的頻道', async () => {
      const id = await makeChannel();
      const root = await chat.send(u.ann, id, '進度 100% 完成');
      for (const text of ['100 個', 'a_b', 'aXb', 'C:\\temp']) await chat.send(u.ann, id, text);
      await chat.send(u.bob, id, 'Hello 100%', { parentId: root.id });
      const gone = await chat.send(u.ann, id, 'hello 刪掉的');
      await chat.ok(u.ann, `DELETE /messages/${gone.id}`);
      const search = async (q: string) =>
        contents(await chat.ok(u.bob, `GET /messages/search/${id}?q=${encodeURIComponent(q)}`));
      expect(await search('100%')).toEqual(['Hello 100%', '進度 100% 完成']);
      expect(await search('hello')).toEqual(['Hello 100%']);
      expect(await search('A_B')).toEqual(['a_b']);
      expect(await search('\\t')).toEqual(['C:\\temp']);
      expect(await search('%')).toHaveLength(2);
      expect(await search('  ')).toEqual([]);
      expect(await search('別的頻道')).toEqual([]);
    });
  });

  describe('編輯', () => {
    it('只能改自己的；回應、事件、列表的內容相同；沒有真的改就不送事件', async () => {
      const channelId = await makeChannel();
      const message = await chat.send(u.bob, channelId, '原本');
      const [bob, route] = [await chat.connect(u.bob), `PUT /messages/${message.id}`];
      expect((await chat.call(u.ann, route, { content: '別人改' })).status).toBe(403);
      const edited = await chat.ok(u.bob, route, { content: '改過' });
      expect(edited).toEqual({ ...message, content: '改過', editedAt: expect.any(String) });
      expect(await chat.ok(u.bob, route, { content: '改過' })).toEqual(edited);
      expect(await history(channelId)).toEqual([edited]);
      await bob.settle();
      expect(bob.of('messageUpdated')).toEqual([edited]);
    });

    it('不能把文字訊息改成空的；有附件的可以只留附件', async () => {
      const channelId = await makeChannel();
      const plain = await chat.send(u.ann, channelId, '文字');
      expect(await chat.call(u.ann, `PUT /messages/${plain.id}`, { content: ' ' })).toMatchObject({
        status: 400,
        body: { code: 'empty_message' },
      });
      const withFile = await chat.send(u.ann, channelId, '說明', { fileIds: [(await makeFile()).id] });
      expect(await chat.ok(u.ann, `PUT /messages/${withFile.id}`, { content: '' })).toMatchObject({
        content: null,
        files: withFile.files,
      });
    });
  });

  describe('刪除', () => {
    it('附件是 2026-12-25 以前的舊檔（沒有 objectKey）：物件路徑從舊網址反推，一樣清掉', async () => {
      const storage = chat.get(StorageService) as { bucket?: string };
      storage.bucket = 'oidea-uploads';
      try {
        const channelId = await makeChannel();
        const legacyKey = `${workspaceId}/1700000000000-舊檔 #1.txt`;
        const legacy = await makeFile({ objectKey: null, url: `minio:9000/oidea-uploads/${legacyKey}` });
        const elsewhere = await makeFile({ objectKey: null, url: 'minio:9000/other-bucket/x.txt' });
        const message = await chat.send(u.ann, channelId, '舊附件', { fileIds: [legacy.id, elsewhere.id] });
        const before = chat.removedObjects.length;
        await chat.ok(u.ann, `DELETE /messages/${message.id}`);
        // 反推不出路徑的（不是現在這個 bucket）就不動物件
        expect(chat.removedObjects.slice(before)).toEqual([legacyKey]);
        expect(await prisma.file.count({ where: { id: { in: [legacy.id, elsewhere.id] }, deletedAt: null } })).toBe(0);
      } finally {
        delete storage.bucket;
      }
    });

    it('有回覆的主訊息留下空殼：每個讀得到的地方都不含原本的內容、附件與表情；回覆刪光後空殼也消失', async () => {
      const channelId = await makeChannel();
      const file = await makeFile({ fileName: '機密.pdf' });
      const root = await chat.send(u.ann, channelId, '機密內容', { fileIds: [file.id], metadata: { note: '機密' } });
      await chat.ok(u.bob, `POST /messages/${root.id}/reactions`, { emoji: '👍' });
      await chat.ok(u.bob, `PUT /messages/${root.id}/pin`);
      const reply = await chat.send(u.bob, channelId, '回覆', { parentId: root.id });
      const bob = await chat.connect(u.bob);

      const removal = await chat.ok(u.ann, `DELETE /messages/${root.id}`);
      expect(removal).toEqual({ id: root.id, channelId, parentId: null, tombstone: true });
      await bob.settle();
      expect(bob.of('messageDeleted')).toEqual([removal]);
      expect(bob.of('pinUpdated')).toEqual([{ channelId, messageId: root.id, pinned: false }]);
      const shell = {
        ...root,
        deletedAt: expect.any(String),
        content: null,
        metadata: null,
        files: [],
        reactions: [],
        pinned: false,
        _count: { replies: 1 },
      };
      expect(await history(channelId)).toEqual([shell]);
      expect(await history(channelId, `?around=${root.id}`)).toEqual([shell]);
      expect(await chat.ok(u.bob, `GET /messages/${root.id}`)).toEqual(shell);
      expect(await chat.ok(u.bob, `GET /messages/thread/${root.id}`)).toEqual([reply]);
      expect(await chat.ok(u.bob, `GET /messages/channel/${channelId}/pinned`)).toEqual([]);
      expect(await chat.ok(u.bob, `GET /messages/search/${channelId}?q=${encodeURIComponent('機密')}`)).toEqual([]);
      expect(await prisma.file.findUnique({ where: { id: file.id } })).toMatchObject({ deletedAt: expect.any(Date) });
      expect(chat.removedObjects).toContain(file.objectKey);

      const gone: Array<[string, unknown?]> = [
        [`PUT /messages/${root.id}`, { content: '復活' }],
        [`DELETE /messages/${root.id}`],
        [`POST /messages/${root.id}/reactions`, { emoji: '👍' }],
        [`PUT /messages/${root.id}/pin`],
        [`POST /messages/${root.id}/convert-to-task`, { projectId: 'p', columnId: 'c' }],
      ];
      for (const [route, body] of gone) expect([route, (await chat.call(u.ann, route, body)).status]).toEqual([route, 404]);

      await bob.clear();
      await chat.ok(u.bob, `DELETE /messages/${reply.id}`);
      await bob.settle();
      expect(bob.of('messageDeleted')).toEqual([
        { id: reply.id, channelId, parentId: root.id, tombstone: false, parentReplyCount: 0 },
        { id: root.id, channelId, parentId: null, tombstone: false },
      ]);
      expect(await history(channelId)).toEqual([]);
      expect((await chat.call(u.bob, `GET /messages/${root.id}`)).status).toBe(404);
    });

    it('沒有回覆就整則消失；能管理頻道的人可以刪別人的，一般成員不行', async () => {
      const channelId = await makeChannel('public');
      const [byAnn, byBob, another] = [
        await chat.send(u.ann, channelId, 'ann'),
        await chat.send(u.bob, channelId, 'bob'),
        await chat.send(u.bob, channelId, 'bob 2'),
      ];
      expect((await chat.call(u.bob, `DELETE /messages/${byAnn.id}`)).status).toBe(403);
      expect(await chat.ok(u.ann, `DELETE /messages/${byBob.id}`)).toMatchObject({ tombstone: false });
      await chat.ok(u.owner, `DELETE /messages/${another.id}`);
      expect(await history(channelId)).toEqual([byAnn]);
    });

    it('回覆與刪除同時發生：不是回覆不成立，就是留下空殼，不會有回覆掛在消失的訊息底下', async () => {
      for (let round = 0; round < 8; round++) {
        const channelId = await makeChannel();
        const { id } = await chat.send(u.ann, channelId, 'root');
        const reply = { channelId, parentId: id, content: 'reply' };
        const [replied, removal] = await Promise.all([
          chat.call(u.bob, 'POST /messages', reply),
          chat.ok(u.ann, `DELETE /messages/${id}`),
        ]);
        if (replied.status === 201) {
          expect(removal.tombstone).toBe(true);
          expect(await history(channelId)).toMatchObject([{ id, content: null, _count: { replies: 1 } }]);
        } else {
          expect(replied).toMatchObject({ status: 400, body: { code: 'invalid_parent' } });
          expect(removal.tombstone).toBe(false);
          expect(await history(channelId)).toEqual([]);
        }
      }
    });
  });

  describe('表情與釘選', () => {
    it('同時或重複按同一個表情只算一次；事件只在有變動時送，內容跟訊息一致', async () => {
      const channelId = await makeChannel();
      const { id } = await chat.send(u.ann, channelId, 'hi');
      const bob = await chat.connect(u.bob);
      const add = (userId: string, emoji: string) => chat.ok(userId, `POST /messages/${id}/reactions`, { emoji });
      const remove = (emoji: string) =>
        chat.ok(u.bob, `DELETE /messages/${id}/reactions/${encodeURIComponent(emoji)}`);
      const [first] = await Promise.all([add(u.bob, '👍'), add(u.bob, '👍'), add(u.bob, ' 👍 ')]);
      const reaction = { id: expect.any(String), messageId: id, createdAt: expect.any(String) };
      const liked = { ...reaction, userId: u.bob, emoji: '👍' };
      expect(first).toEqual({ messageId: id, channelId, parentId: null, reactions: [liked] });
      const both = await add(u.ann, '👍');
      expect(both.reactions).toEqual([liked, { ...liked, userId: u.ann }]);
      expect((await history(channelId))[0].reactions).toEqual(both.reactions);
      const left = await remove('👍');
      expect(left.reactions).toEqual([{ ...liked, userId: u.ann }]);
      expect(await remove('👍')).toEqual(left);
      expect(await remove('🎉')).toEqual(left);
      await bob.settle();
      expect(bob.of('reactionUpdated')).toEqual([first, both, left]);
      for (const emoji of ['', '  ', 'x'.repeat(65)]) {
        expect((await chat.call(u.bob, `POST /messages/${id}/reactions`, { emoji })).status).toBe(400);
      }
    });

    it('釘選與取消：重複按不算錯，事件只在有變動時送，訊息與釘選列表一致', async () => {
      const channelId = await makeChannel();
      const { id } = await chat.send(u.ann, channelId, 'hi');
      const bob = await chat.connect(u.bob);
      const pinned = { channelId, messageId: id, pinned: true };
      const results = await Promise.all([1, 2, 3].map(() => chat.ok(u.bob, `PUT /messages/${id}/pin`)));
      expect(results).toEqual([pinned, pinned, pinned]);
      const [message] = await history(channelId);
      expect(message.pinned).toBe(true);
      expect(await chat.ok(u.ann, `GET /messages/channel/${channelId}/pinned`)).toEqual([
        {
          id: expect.any(String),
          channelId,
          messageId: id,
          pinnedBy: u.bob,
          pinnedAt: expect.any(String),
          message,
        },
      ]);
      for (let i = 0; i < 2; i++) {
        expect(await chat.ok(u.ann, `PUT /messages/${id}/unpin`)).toEqual({ ...pinned, pinned: false });
      }
      expect(await chat.ok(u.ann, `GET /messages/channel/${channelId}/pinned`)).toEqual([]);
      await bob.settle();
      expect(bob.of('pinUpdated').map((e) => e.pinned)).toEqual([true, false]);
    });
  });
});
