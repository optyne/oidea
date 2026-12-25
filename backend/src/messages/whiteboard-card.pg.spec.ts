import { describePg, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';
import { WhiteboardModule } from '../whiteboard/whiteboard.module';

/** 聊天裡的白板卡片跟著白板走：白板改名、刪除，已經送出的卡片也跟著變。 */
describePg('白板卡片（真的 HTTP、socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma, [WhiteboardModule]);
  let workspaceId: string;
  let u: Record<'owner' | 'ann' | 'bob', string>;
  let channelCount = 0;

  beforeAll(async () => {
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']));
  });
  afterAll(() => chat.stop());
  afterEach(() => chat.disconnectAll());

  const makeChannel = async (): Promise<string> =>
    (await chat.ok(u.ann, 'POST /channels', { workspaceId, name: `w${++channelCount}`, type: 'private', memberIds: [u.bob] })).id;
  const share = (channelId: string, whiteboardId: string) =>
    chat.ok(u.ann, 'POST /messages', { channelId, type: 'whiteboard', metadata: { whiteboardId } });

  it('白板改名：每一張卡片的標題都換掉，頻道裡的人收到 messageUpdated；只改說明不會重送', async () => {
    const board = await chat.ok(u.ann, 'POST /whiteboard', { workspaceId, title: '舊名字' });
    const other = await chat.ok(u.ann, 'POST /whiteboard', { workspaceId, title: '別的白板' });
    const [first, second] = [await makeChannel(), await makeChannel()];
    const cards = [await share(first, board.id), await share(second, board.id)];
    const untouched = await share(first, other.id);
    const removed = await share(first, board.id);
    await chat.ok(u.ann, `DELETE /messages/${removed.id}`);
    const bob = await chat.connect(u.bob);

    await chat.ok(u.owner, `PUT /whiteboard/${board.id}`, { title: '新名字' });
    await bob.settle();
    const updated = bob.of('messageUpdated');
    expect(updated.map((m) => m.id).sort()).toEqual(cards.map((m) => m.id).sort());
    for (const card of cards) {
      const now = { ...card, metadata: { whiteboardId: board.id, title: '新名字' } };
      expect(updated.find((m) => m.id === card.id)).toEqual(now);
      expect(await chat.ok(u.bob, `GET /messages/${card.id}`)).toEqual(now);
    }
    expect(await chat.ok(u.bob, `GET /messages/${untouched.id}`)).toEqual(untouched);

    await chat.ok(u.owner, `PUT /whiteboard/${board.id}`, { description: '只改說明' });
    await bob.settle();
    expect(bob.of('messageUpdated')).toHaveLength(2);
  });

  it('白板刪除：卡片標上 deleted，畫面可以顯示「白板已刪除」', async () => {
    const board = await chat.ok(u.ann, 'POST /whiteboard', { workspaceId, title: '要刪的' });
    const channelId = await makeChannel();
    const card = await share(channelId, board.id);
    const bob = await chat.connect(u.bob);

    await chat.ok(u.ann, `DELETE /whiteboard/${board.id}`);
    const now = { ...card, metadata: { whiteboardId: board.id, title: '要刪的', deleted: true } };
    expect(await bob.waitFor('messageUpdated')).toEqual(now);
    expect(await chat.ok(u.bob, `GET /messages/${card.id}`)).toEqual(now);
  });
});
