import { randomUUID } from 'crypto';
import { describePg, seedWorkspace } from '../common/testing/pg';
import { OFFLINE_GRACE_MS } from './presence.service';
import { RealtimeService } from './realtime.service';
import { ChatHarness } from './testing/chat-harness';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 誰在哪些房間、什麼時候收得到事件（規格 §5.3）。各種事件的內容在 channels／messages 的測試裡。 */
describePg('即時事件與房間（真的 socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma);
  let workspaceId: string;
  let u: Record<'owner' | 'ann' | 'bob' | 'cat', string>;
  let channelCount = 0;

  beforeAll(async () => {
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['owner', 'ann', 'bob', 'cat']));
    // 先建好「全公司」並讓大家都在裡面
    await chat.ok(u.owner, `GET /channels?workspaceId=${workspaceId}`);
  });
  afterAll(() => chat.stop());
  afterEach(async () => {
    jest.restoreAllMocks();
    await chat.disconnectAll();
  });

  const makeChannel = async (memberIds: string[], type = 'private'): Promise<string> => {
    const name = `room-${++channelCount}`;
    return (await chat.ok(u.ann, 'POST /channels', { workspaceId, name, type, memberIds })).id;
  };

  /** 讓下一次「照資料庫算房間」讀完資料之後停住：`reached` 表示讀完了，`resume()` 才繼續。 */
  const pauseNextPlacement = () => {
    const service = chat.get(RealtimeService) as any;
    const load = service.loadPlacement.bind(service);
    let resume!: () => void;
    let markReached!: () => void;
    const gate = new Promise<void>((resolve) => (resume = resolve));
    const reached = new Promise<void>((resolve) => (markReached = resolve));
    jest.spyOn(service, 'loadPlacement').mockImplementationOnce(async (userId) => {
      const placement = await load(userId);
      markReached();
      await gate;
      return placement;
    });
    return { reached, resume };
  };

  describe('連線', () => {
    it('第一個收到的事件是 ready', async () => {
      const bob = await chat.connect(u.bob);
      expect(bob.received[0]).toEqual({ event: 'ready', data: { userId: u.bob } });
    });

    it('A 發訊息 B 收到，內容與發送結果、單筆、列表查到的完全相同', async () => {
      const channelId = await makeChannel([u.bob]);
      const file = await prisma.file.create({
        data: {
          workspaceId,
          uploaderId: u.ann,
          fileName: '報價單.pdf',
          fileType: 'application/pdf',
          fileSize: 1234,
          url: 'internal://not-for-clients',
          objectKey: `${workspaceId}/${randomUUID()}`,
        },
      });
      const [annTab, bob] = [await chat.connect(u.ann), await chat.connect(u.bob)];
      const sent = await chat.send(u.ann, channelId, `請看附件 @[bob](${u.bob})`, {
        clientId: randomUUID(),
        fileIds: [file.id],
        metadata: { source: 'test' },
      });
      expect(sent).toMatchObject({ files: [{ id: file.id, fileName: '報價單.pdf', channelId }], pinned: false });
      expect(await bob.waitFor('newMessage')).toEqual(sent);
      expect(await annTab.waitFor('newMessage')).toEqual(sent);
      expect(await chat.ok(u.bob, `GET /messages/${sent.id}`)).toEqual(sent);
      expect(await chat.ok(u.bob, `GET /messages/channel/${channelId}`)).toEqual([sent]);
      expect(JSON.stringify(bob.received)).not.toMatch(/not-for-clients|objectKey/);

      const reply = await chat.send(u.ann, channelId, '收到請回', { parentId: sent.id });
      expect(await bob.waitFor('newMessage', (m) => m.id === reply.id)).toEqual({ ...reply, parentReplyCount: 1 });
      expect(await chat.ok(u.bob, `GET /messages/thread/${sent.id}`)).toEqual([reply]);
    });

    it('收到 ready 才抓列表：連線途中一直有人發訊息，也一則都不會漏', async () => {
      const channelId = await makeChannel([u.bob]);
      const sent: string[] = [];
      const stream = (async () => {
        for (let i = 0; i < 40; i++) sent.push((await chat.send(u.ann, channelId, `m${i}`)).id);
      })();
      const tabs = await Promise.all(
        Array.from({ length: 6 }, async (_, i) => {
          await sleep(i * 50);
          const socket = await chat.connect(u.bob);
          return { socket, history: await chat.ok(u.bob, `GET /messages/channel/${channelId}?limit=100`) };
        }),
      );
      await stream;
      for (const { socket, history } of tabs) {
        await socket.settle();
        const seen = new Set([...history, ...socket.of('newMessage')].map((m) => m.id));
        expect(sent.filter((id) => !seen.has(id))).toEqual([]);
      }
    });

    it('算房間的途中才連上的人，要等下一次算完才算準備好', async () => {
      await chat.connect(u.bob);
      const first = pauseNextPlacement();
      const syncing = chat.get(RealtimeService).sync([u.bob]);
      await first.reached;
      // 這時 bob 才被加進頻道、才開新分頁：第一次讀到的結果裡沒有這個頻道
      const joining = makeChannel([u.bob]);
      const newTab = chat.open(u.bob);
      await newTab.accepted;
      while (!(chat.get(RealtimeService) as any).arriving.has(u.bob)) await sleep(5);

      const second = pauseNextPlacement();
      first.resume();
      await second.reached;
      await newTab.settle();
      expect(newTab.of('ready')).toEqual([]);

      second.resume();
      await newTab.waitFor('ready');
      const message = await chat.send(u.ann, await joining, 'welcome');
      expect(await newTab.waitFor('newMessage')).toEqual(message);
      await syncing;
    });
  });

  describe('加入頻道', () => {
    it('被拉進頻道的人不用重連：每個分頁都收到自己角度的摘要，接著就收得到訊息', async () => {
      const channelId = await makeChannel([]);
      await chat.send(u.ann, channelId, '在 bob 進來之前');
      const [ann, bob, bobTab] = [await chat.connect(u.ann), await chat.connect(u.bob), await chat.connect(u.bob)];
      await chat.ok(u.ann, `POST /channels/${channelId}/members`, { userIds: [u.bob] });
      const message = await chat.send(u.ann, channelId, '歡迎');

      const added = await bob.waitFor('channelAdded');
      expect(added).toMatchObject({ isMember: true, myRole: 'member', canManage: false, unreadCount: 0 });
      expect(await bobTab.waitFor('channelAdded')).toEqual(added);
      expect(await bob.waitFor('newMessage')).toEqual(message);
      expect(await bobTab.waitFor('newMessage')).toEqual(message);
      expect(await ann.waitFor('channelUpdated', (c) => c.id === channelId)).toMatchObject({ memberCount: 2 });

      // 最後才列頻道：列頻道本身也會調整房間，先呼叫的話上面就測不出來了
      const listed = (await chat.ok(u.bob, `GET /channels?workspaceId=${workspaceId}`)).find(
        (c: any) => c.id === channelId,
      );
      expect(listed).toEqual({ ...added, unreadCount: 1, lastMessageAt: message.createdAt });
    });

    it('連線與被加入同時發生：一定收得到之後的訊息', async () => {
      for (let i = 0; i < 12; i++) {
        const channelId = await makeChannel([]);
        const [socket] = await Promise.all([
          chat.connect(u.bob),
          chat.ok(u.ann, `POST /channels/${channelId}/members`, { userIds: [u.bob] }),
        ]);
        const message = await chat.send(u.ann, channelId, 'hello');
        await socket.settle();
        expect(socket.of('newMessage')).toEqual([message]);
        await socket.close();
      }
    });
  });

  describe('離開頻道與工作空間', () => {
    it.each([
      ['自己離開', 'left', (id: string) => chat.ok(u.bob, `POST /channels/${id}/leave`)],
      ['被移出頻道', 'removed', (id: string) => chat.ok(u.ann, `DELETE /channels/${id}/members/${u.bob}`)],
    ])('%s：還連著線的每個分頁立刻收不到新訊息', async (_label, reason, leave) => {
      const channelId = await makeChannel([u.bob]);
      const [bob, bobTab] = [await chat.connect(u.bob), await chat.connect(u.bob)];
      await chat.send(u.ann, channelId, 'before');
      await leave(channelId);
      await chat.send(u.ann, channelId, 'top secret');
      for (const socket of [bob, bobTab]) {
        await socket.settle();
        expect(socket.of('newMessage').map((m) => m.content)).toEqual(['before']);
        expect(socket.of('channelRemoved')).toEqual([{ channelId, reason }]);
        expect(await socket.request('typing', { channelId })).toMatchObject({ error: { code: 'forbidden' } });
      }
    });

    it('頻道刪除：每個成員都收到通知，房間清空', async () => {
      const channelId = await makeChannel([u.bob]);
      const [ann, bob] = [await chat.connect(u.ann), await chat.connect(u.bob)];
      await chat.ok(u.ann, `DELETE /channels/${channelId}`);
      for (const socket of [ann, bob]) {
        expect(await socket.waitFor('channelRemoved')).toEqual({ channelId, reason: 'deleted' });
        expect(await socket.request('typing', { channelId })).toMatchObject({ error: { code: 'forbidden' } });
      }
    });

    it('被移出工作空間：立刻收不到任何頻道的訊息，也收不到同事的上下線', async () => {
      const seeded = await seedWorkspace(prisma, ['boss', 'staff', 'leaver']);
      const { boss, staff, leaver } = seeded.users;
      const list = await chat.ok(boss, `GET /channels?workspaceId=${seeded.workspaceId}`);
      const everyone = list[0].id;
      const { id: secret } = await chat.ok(boss, 'POST /channels', {
        workspaceId: seeded.workspaceId,
        name: 'secret',
        type: 'private',
        memberIds: [leaver],
      });
      const socket = await chat.connect(leaver);
      await socket.clear();

      await chat.ok(boss, `DELETE /workspaces/${seeded.workspaceId}/members/${leaver}`);
      await chat.send(boss, everyone, 'company news');
      await chat.send(boss, secret, 'top secret');
      await chat.connect(staff);
      await socket.settle();
      const removed = socket.of('channelRemoved');
      expect(new Set(removed.map((e) => e.channelId))).toEqual(new Set([everyone, secret]));
      expect(removed.map((e) => e.reason)).toEqual(['removed', 'removed']);
      // 除了被移出的通知，其他什麼都沒有
      expect(socket.received.filter((e) => e.event !== 'channelRemoved' && e.event !== 'ws_error')).toEqual([
        { event: 'workspaceRemoved', data: { workspaceId: seeded.workspaceId } },
      ]);
    });

    it.each([
      ['被移出頻道', (id: string) => chat.ok(u.ann, `DELETE /channels/${id}/members/${u.bob}`)],
      ['頻道被刪除', (id: string) => chat.ok(u.ann, `DELETE /channels/${id}`)],
    ])('正在算房間的時候%s：不會被稍早讀到的結果加回去', async (_label, remove) => {
      const channelId = await makeChannel([u.bob]);
      const bob = await chat.connect(u.bob);
      const pause = pauseNextPlacement();
      const syncing = chat.get(RealtimeService).sync([u.bob]);
      await pause.reached;
      await remove(channelId);
      pause.resume();
      await syncing;
      expect(await bob.request('typing', { channelId })).toMatchObject({ error: { code: 'forbidden' } });
    });

    it('連線與被移出同時發生：之後的訊息一則都收不到', async () => {
      for (let i = 0; i < 12; i++) {
        const channelId = await makeChannel([u.bob]);
        const [socket] = await Promise.all([
          chat.connect(u.bob),
          chat.ok(u.ann, `DELETE /channels/${channelId}/members/${u.bob}`),
        ]);
        await chat.send(u.ann, channelId, 'top secret');
        await socket.settle();
        expect(socket.of('newMessage')).toEqual([]);
        await socket.close();
      }
    });
  });

  describe('上線狀態', () => {
    /** 離線要等約 10 秒才成立；測試裡把那個計時器縮短。 */
    const shortenGraceTo = (ms: number) => {
      const original = global.setTimeout;
      jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void, delay?: number) =>
        original(fn, delay === OFFLINE_GRACE_MS ? ms : delay)) as typeof setTimeout);
    };
    const presenceOf = (events: any[], userId: string) => events.filter((e) => e.userId === userId).map((e) => e.online);

    it('第一條連線算上線、最後一條斷掉才算離線；換連線不會閃爍', async () => {
      const { users } = await seedWorkspace(prisma, ['watcher', 'worker']);
      const watcher = await chat.connect(users.watcher);
      const first = await chat.connect(users.worker);
      const second = await chat.connect(users.worker);
      expect(await watcher.waitFor('presence', (e) => e.userId === users.worker)).toEqual({
        userId: users.worker,
        online: true,
      });

      shortenGraceTo(150);
      await first.close();
      await second.close();
      const renewed = await chat.connect(users.worker);
      await sleep(300);
      await watcher.settle();
      expect(presenceOf(watcher.of('presence'), users.worker)).toEqual([true]);

      await renewed.close();
      await watcher.waitFor('presence', (e) => e.userId === users.worker && !e.online);
      expect(presenceOf(watcher.of('presence'), users.worker)).toEqual([true, false]);
    });

    it('只有同工作空間的人知道', async () => {
      const [here, elsewhere] = [
        await seedWorkspace(prisma, ['worker']),
        await seedWorkspace(prisma, ['stranger']),
      ];
      const stranger = await chat.connect(elsewhere.users.stranger);
      await chat.connect(here.users.worker);
      await stranger.settle();
      expect(presenceOf(stranger.of('presence'), here.users.worker)).toEqual([]);
    });
  });
});
