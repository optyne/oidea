import { randomUUID } from 'crypto';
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

  it('同時送出很多則：每一則都有先後，讀到第 k 則就剛好剩下後面的', async () => {
    const channelId = await makeChannel([u.bob, u.cat]);
    await Promise.all(Array.from({ length: 24 }, (_, i) => chat.send(i % 2 ? u.ann : u.cat, channelId, `m${i}`)));
    const messages = (await chat.ok(u.bob, `GET /messages/channel/${channelId}`)).reverse();
    expect(new Set(messages.map((m: any) => m.createdAt)).size).toBe(24);
    for (const [i, { id }] of messages.entries()) {
      expect((await read(u.bob, channelId, { lastMessageId: id })).unreadCount).toBe(23 - i);
    }
  });

  it('沒指定就是讀到現在；緊接著的下一則照樣算未讀', async () => {
    const channelId = await makeChannel();
    for (let i = 0; i < 10; i++) {
      await chat.send(u.ann, channelId, `m${i}`);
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

  it('好幾個分頁同時標已讀、按「全部已讀」：全部成功', async () => {
    const channelId = await makeChannel();
    const at = (i: number) => new Date(Date.now() - 60_000 + i);
    const messages = Array.from({ length: 400 }, (_, i) => ({ id: randomUUID(), createdAt: at(i) }));
    await prisma.channelMember.updateMany({ where: { channelId }, data: { lastReadAt: at(-1) } });
    await prisma.message.createMany({
      data: messages.map((m) => ({ ...m, channelId, senderId: u.ann, content: '@bob' })),
    });
    for (let round = 0; round < 6; round++) {
      await prisma.mention.deleteMany({ where: { userId: u.bob } });
      await prisma.mention.createMany({ data: messages.map(({ id }) => ({ messageId: id, userId: u.bob })) });
      await prisma.notification.deleteMany({ where: { userId: u.bob } });
      await prisma.notification.createMany({
        data: messages.map(({ id, createdAt }) => ({
          userId: u.bob,
          type: 'mention',
          title: 'x',
          link: `/chat/channel/${channelId}?messageId=${id}`,
          createdAt,
        })),
      });
      // 「全部已讀」只有一句 SQL、「標已讀」前面還有好幾句，錯開一點送才會真的撞在一起
      const results = await Promise.all(
        [0, 5, 10, 15, 20, 25, 30, 35].flatMap((delay) => [
          chat.call(u.bob, `POST /channels/${channelId}/read`, { lastMessageId: messages[399].id }),
          sleep(delay).then(() => chat.call(u.bob, 'POST /notifications/read-all')),
        ]),
      );
      expect(results.filter((r) => r.status !== 201)).toEqual([]);
      expect(await listed(u.bob, channelId)).toMatchObject({ unreadCount: 0, mentionCount: 0 });
      expect(await unreadOf(channelId)).toEqual([]);
    }
  });
});
