import { randomUUID } from 'crypto';
import { Clock } from '../common/clock';
import { describePg, seedWorkspace } from '../common/testing/pg';
import { MessageNotifier } from '../messages/message-notifier.service';
import { ChatHarness } from '../realtime/testing/chat-harness';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 未讀、提及數與「標記已讀」（規格 §5.1）。 */
describePg('未讀與已讀（真的 HTTP、socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma);
  let workspaceId: string;
  let u: Record<'ann' | 'bob' | 'cat', string>;
  let count = 0;

  beforeAll(async () => {
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['ann', 'bob', 'cat']));
  });
  afterAll(() => chat.stop());
  afterEach(async () => {
    jest.restoreAllMocks();
    await chat.disconnectAll();
  });

  const makeChannel = async (memberIds = [u.bob], type = 'private'): Promise<string> =>
    (await chat.ok(u.ann, 'POST /channels', { workspaceId, name: `r${++count}`, type, memberIds })).id;
  const read = (userId: string, channelId: string, body: object = {}) =>
    chat.ok(userId, `POST /channels/${channelId}/read`, body);
  const listed = async (userId: string, channelId: string) =>
    (await chat.ok(userId, `GET /channels?workspaceId=${workspaceId}`)).find((c: any) => c.id === channelId);
  /** bob 在這個頻道裡還沒讀的通知，連到哪些訊息（舊到新）。 */
  const unreadOf = async (channelId: string): Promise<string[]> => {
    const all = await chat.ok(u.bob, 'GET /notifications?unread=true');
    const links = all.map((n: any) => /^\/chat\/channel\/(.+)\?messageId=([^&]+)/.exec(n.link));
    return links.filter((l: string[]) => l[1] === channelId).map((l: string[]) => l[2]).reverse();
  };
  /** 伺服器的時鐘停住，這條測試結束才恢復。 */
  const freezeClock = () => jest.spyOn(chat.get(Clock), 'now').mockReturnValue(new Date());

  it('讀到第三則時第四則仍算未讀；只會往前不會往回；同步給自己的其他分頁，不告訴別人', async () => {
    const channelId = await makeChannel();
    const m: any[] = [];
    for (const text of ['1', '2', '3', '4']) m.push(await chat.send(u.ann, channelId, text));
    expect(await listed(u.bob, channelId)).toMatchObject({ unreadCount: 4, lastMessageAt: m[3].createdAt });
    const [ann, bob, bobTab] = [await chat.connect(u.ann), await chat.connect(u.bob), await chat.connect(u.bob)];

    const third = await read(u.bob, channelId, { lastMessageId: m[2].id });
    expect(third).toEqual({ channelId, lastReadAt: m[2].createdAt, unreadCount: 1, mentionCount: 0 });
    expect(await listed(u.bob, channelId)).toMatchObject({ unreadCount: 1, lastReadAt: m[2].createdAt });
    for (const tab of [bob, bobTab]) expect(await tab.waitFor('channelRead')).toEqual(third);

    expect(await read(u.bob, channelId, { lastMessageId: m[0].id })).toEqual(third);
    await Promise.all(m.map(({ id }) => read(u.bob, channelId, { lastMessageId: id })));
    const last = { channelId, lastReadAt: m[3].createdAt, unreadCount: 0, mentionCount: 0 };
    expect(await read(u.bob, channelId, { lastMessageId: m[1].id })).toEqual(last);
    await bobTab.settle();
    // 沒有變動就不送事件，所以剛好兩次：讀到第三則、讀到第四則
    expect(bobTab.of('channelRead')).toEqual([third, last]);
    await ann.settle();
    expect(ann.of('channelRead')).toEqual([]);
  });

  it('同一毫秒送出很多則：每一則都有先後，讀到第 k 則就剛好剩下後面的', async () => {
    const channelId = await makeChannel([u.bob, u.cat]);
    freezeClock();
    await Promise.all(Array.from({ length: 24 }, (_, i) => chat.send(i % 2 ? u.ann : u.cat, channelId, `m${i}`)));
    const messages = (await chat.ok(u.bob, `GET /messages/channel/${channelId}`)).reverse();
    expect(new Set(messages.map((m: any) => m.createdAt)).size).toBe(24);
    for (const [i, { id }] of messages.entries()) {
      expect((await read(u.bob, channelId, { lastMessageId: id })).unreadCount).toBe(23 - i);
    }
  });

  it('沒指定就是讀到現在；緊接著（同一毫秒）的下一則照樣算未讀', async () => {
    const channelId = await makeChannel();
    freezeClock();
    // 第一輪是空頻道
    for (let i = 0; i < 3; i++) {
      const [state] = await Promise.all([read(u.bob, channelId), read(u.bob, channelId)]);
      expect(state).toMatchObject({ unreadCount: 0 });
      await chat.send(u.ann, channelId, 'next');
      expect(await listed(u.bob, channelId)).toMatchObject({ unreadCount: 1 });
    }
  });

  it('沒指定時會等正在寫入的訊息寫完：不會把還看不到的訊息當成看過', async () => {
    const channelId = await makeChannel();
    const notifier = chat.get(MessageNotifier);
    const notify = notifier.notify.bind(notifier);
    let release!: () => void;
    let markWriting!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const writing = new Promise<void>((resolve) => (markWriting = resolve));
    jest.spyOn(notifier, 'notify').mockImplementationOnce(async (...args) => {
      markWriting();
      await gate;
      return notify(...args);
    });
    const sending = chat.send(u.ann, channelId, 'not committed yet');
    await writing;
    const reading = read(u.bob, channelId);
    expect(await Promise.race([reading, sleep(200).then(() => 'waiting')])).toBe('waiting');
    release();
    const { createdAt } = await sending;
    expect((await reading).lastReadAt >= createdAt).toBe(true);
  });

  it('自己發的不算未讀；發了訊息就是看到那裡了，也同步給自己的其他分頁', async () => {
    const channelId = await makeChannel();
    await chat.send(u.ann, channelId, `@[bob](${u.bob}) 在嗎`);
    const bob = await chat.connect(u.bob);
    const reply = await chat.send(u.bob, channelId, '在');
    const state = { lastReadAt: reply.createdAt, unreadCount: 0, mentionCount: 0 };
    expect(await bob.waitFor('channelRead')).toEqual({ channelId, ...state });
    expect(await listed(u.bob, channelId)).toMatchObject(state);
    expect(await listed(u.ann, channelId)).toMatchObject({ unreadCount: 1 });
    expect(await unreadOf(channelId)).toEqual([]);
  });

  it('討論串回覆不算未讀、不改最後訊息時間，但裡面的提及算數；打開頻道清掉提及，打開討論串才清掉它的通知', async () => {
    const channelId = await makeChannel();
    const early = await chat.send(u.ann, channelId, `@[bob](${u.bob}) 早`);
    const late = await chat.send(u.ann, channelId, `@[bob](${u.bob}) 晚`);
    const reply = await chat.send(u.ann, channelId, `@[bob](${u.bob}) 串裡`, { parentId: early.id });
    expect(await listed(u.bob, channelId)).toMatchObject({
      unreadCount: 2,
      mentionCount: 3,
      lastMessageAt: late.createdAt,
    });
    expect(await unreadOf(channelId)).toEqual([early.id, late.id, reply.id]);

    // 讀到第一則：它的提及與通知、以及討論串裡的提及都算看過；後面那則主訊息的還在
    expect(await read(u.bob, channelId, { lastMessageId: early.id })).toMatchObject({ unreadCount: 1, mentionCount: 1 });
    expect(await unreadOf(channelId)).toEqual([late.id, reply.id]);

    // 打開討論串：不動已讀位置，只清掉這個討論串的通知
    const again = await chat.send(u.ann, channelId, `@[bob](${u.bob}) 串裡 2`, { parentId: early.id });
    expect(await unreadOf(channelId)).toEqual([late.id, reply.id, again.id]);
    expect(await read(u.bob, channelId, { threadId: early.id })).toEqual({
      channelId,
      lastReadAt: early.createdAt,
      unreadCount: 1,
      mentionCount: 1,
    });
    expect(await unreadOf(channelId)).toEqual([late.id]);

    expect(await read(u.bob, channelId)).toMatchObject({ unreadCount: 0, mentionCount: 0 });
    expect(await unreadOf(channelId)).toEqual([]);
  });

  it('刪除的訊息不再算未讀與提及', async () => {
    const channelId = await makeChannel();
    const { id } = await chat.send(u.ann, channelId, `@[bob](${u.bob}) 打錯了`);
    expect(await listed(u.bob, channelId)).toMatchObject({ unreadCount: 1, mentionCount: 1 });
    await chat.ok(u.ann, `DELETE /messages/${id}`);
    expect(await listed(u.bob, channelId)).toMatchObject({ unreadCount: 0, mentionCount: 0, lastMessageAt: null });
    expect(await unreadOf(channelId)).toEqual([]);
  });

  it('沒加入的公開頻道：未讀是 0，沒有已讀位置；被提到的打開看過就清掉', async () => {
    const channelId = await makeChannel([], 'public');
    await chat.send(u.ann, channelId, `@[bob](${u.bob}) 來看看`);
    const outside = { lastReadAt: null, unreadCount: 0 };
    expect(await listed(u.bob, channelId)).toMatchObject({ isMember: false, ...outside, mentionCount: 1 });
    expect(await unreadOf(channelId)).toHaveLength(1);
    expect(await read(u.bob, channelId)).toEqual({ channelId, ...outside, mentionCount: 0 });
    expect(await unreadOf(channelId)).toEqual([]);
  });

  it('別的頻道的訊息、不是主訊息的 threadId、亂給的內容 → 400，什麼都不動', async () => {
    const [channelId, other] = [await makeChannel(), await makeChannel()];
    const root = await chat.send(u.ann, channelId, `@[bob](${u.bob}) 1`);
    const reply = await chat.send(u.ann, channelId, '回覆', { parentId: root.id });
    const elsewhere = await chat.send(u.ann, other, '別的頻道');
    const before = await listed(u.bob, channelId);
    for (const body of [
      { lastMessageId: elsewhere.id },
      { lastMessageId: 'no-such-message' },
      { lastMessageId: { evil: 1 } },
      { threadId: elsewhere.id },
      { threadId: reply.id },
    ]) {
      expect((await chat.call(u.bob, `POST /channels/${channelId}/read`, body)).status).toBe(400);
    }
    expect(await listed(u.bob, channelId)).toEqual(before);
  });

  it('打開頻道的同時按「全部已讀」：兩邊都成功，不會互相等到失敗', async () => {
    const channelId = await makeChannel();
    const messages: any[] = [];
    for (const text of ['1', '2', '3']) messages.push(await chat.send(u.ann, channelId, text));
    // 通知的 id 與寫入順序都跟時間相反：兩邊沒有照同一個順序鎖的話，就會各拿著一頭等對方
    const ids = messages.map((_, i) => `${9 - i}-${randomUUID()}`);
    for (const i of [2, 1, 0]) {
      const link = `/chat/channel/${channelId}?messageId=${messages[i].id}`;
      const { createdAt } = messages[i];
      await prisma.notification.create({ data: { id: ids[i], userId: u.bob, type: 'mention', title: 'x', link, createdAt } });
    }
    let requests!: Promise<{ status: number }[]>;
    // 先卡住中間那一則，等兩邊都走到那裡再放開
    await prisma.$transaction(async (tx) => {
      await tx.notification.update({ where: { id: ids[1] }, data: { title: 'y' } });
      requests = Promise.all([
        chat.call(u.bob, `POST /channels/${channelId}/read`, { lastMessageId: messages[2].id }),
        chat.call(u.bob, 'POST /notifications/read-all'),
      ]);
      await sleep(300);
    });
    expect((await requests).map((r) => r.status)).toEqual([201, 201]);
    expect(await unreadOf(channelId)).toEqual([]);
  });
});
