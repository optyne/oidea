import { describePg, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';

/** C-16 跨頻道廣播：同樣內容發到多個頻道，全有全無。 */
describePg('跨頻道廣播 (C-16，真的 HTTP、socket 與 Postgres)', (prisma) => {
  const chat = new ChatHarness(prisma);
  let workspaceId: string;
  let u: Record<'ann' | 'bob' | 'cat', string>;
  let mine: string[];
  let notMine: string;
  let elsewhere: string;

  beforeAll(async () => {
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['ann', 'bob', 'cat']));
    const make = async (creator: string, name: string, memberIds: string[], inWorkspace = workspaceId) =>
      (await chat.ok(creator, 'POST /channels', { workspaceId: inWorkspace, name, memberIds })).id as string;
    mine = [await make(u.ann, 'a', [u.bob]), await make(u.ann, 'b', [u.bob])];
    notMine = await make(u.cat, 'c', []);
    const other = await prisma.workspace.create({
      data: { name: 'other', slug: `other-${u.ann}`, ownerId: u.ann, members: { create: { userId: u.ann, role: 'owner' } } },
    });
    elsewhere = await make(u.ann, 'd', [], other.id);
  });
  afterAll(() => chat.stop());
  afterEach(() => chat.disconnectAll());

  const broadcast = (channelIds: string[], body: object = { content: 'hello' }) =>
    chat.call(u.ann, 'POST /messages/broadcast', { channelIds, ...body });

  it('TC-C16-001: 每個頻道各一則、共用 broadcastId；收到的事件跟一般訊息同一種格式', async () => {
    const bob = await chat.connect(u.bob);
    const { status, body } = await broadcast(mine);
    expect(status).toBe(201);
    expect(body.broadcastId).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.messages.map((m: any) => m.channelId).sort()).toEqual([...mine].sort());
    for (const m of body.messages) expect(m).toMatchObject({ content: 'hello', broadcastId: body.broadcastId });
    await bob.settle();
    expect(bob.of('newMessage')).toEqual(body.messages);
    for (const m of body.messages) expect(await chat.ok(u.bob, `GET /messages/${m.id}`)).toEqual(m);
  });

  it('TC-C16-002: channelIds 重複自動去重', async () => {
    expect((await broadcast([mine[0], mine[0]])).body.messages).toHaveLength(1);
  });

  it('TC-C16-008: type 與 metadata 帶進每一則', async () => {
    const extra = { content: 'x', type: 'file', metadata: { a: 1 } };
    const { body } = await broadcast(mine, extra);
    for (const m of body.messages) expect(m).toMatchObject(extra);
  });

  it.each<[string, () => string[], string, number]>([
    ['TC-C16-003: 任一頻道不存在', () => [...mine, 'no-such-channel'], 'x', 404],
    ['TC-C16-004: 不是任一頻道的成員', () => [...mine, notMine], 'x', 403],
    ['TC-C16-005: 跨工作空間', () => [...mine, elsewhere], 'x', 400],
    ['TC-C16-006: 沒有頻道', () => [], 'x', 400],
    ['沒有內容', () => mine, ' ', 400],
  ])('%s → 整批拒絕，一則都不寫、不廣播', async (_label, channelIds, content, status) => {
    const bob = await chat.connect(u.bob);
    const before = await prisma.message.count({ where: { senderId: u.ann } });
    expect((await broadcast(channelIds(), { content })).status).toBe(status);
    expect(await prisma.message.count({ where: { senderId: u.ann } })).toBe(before);
    await bob.settle();
    expect(bob.of('newMessage')).toEqual([]);
  });

  it('TC-C16-007: 兩批同時廣播到同樣的頻道、順序相反：都成功，不會互相等', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => broadcast(i % 2 ? mine : [...mine].reverse(), { content: `batch ${i}` })),
    );
    expect(results.filter((r) => r.status !== 201)).toEqual([]);
  });
});
