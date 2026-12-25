import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';

/** 工作空間跟聊天有關的部分：看不到別人的頻道、成員的上線狀態、加入與移出時同步即時連線。 */
describePg('工作空間成員與聊天（真的 HTTP、socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma);
  beforeAll(() => chat.start());
  afterAll(() => chat.stop());
  afterEach(() => chat.disconnectAll());

  const channelsOf = (userId: string, workspaceId: string): Promise<any[]> =>
    chat.ok(userId, `GET /channels?workspaceId=${workspaceId}`);

  it('工作空間的資料裡看不到別人的私人頻道與私訊，連數量也不算', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']);
    const make = async (creator: string, name: string, type: string) =>
      (await chat.ok(creator, 'POST /channels', { workspaceId, name, type })).id;
    const open = await make(users.ann, 'open', 'public');
    const secret = await make(users.ann, 'layoffs', 'private');
    const own = await make(users.bob, 'own', 'private');
    const dm = await chat.ok(users.owner, 'POST /channels/dm', { workspaceId, userIds: [users.ann] });

    const seenByBob = await chat.ok(users.bob, `GET /workspaces/${workspaceId}`);
    expect(seenByBob.channels.map((c: any) => c.id).sort()).toEqual([open, own].sort());
    for (const hidden of [secret, dm.id, 'layoffs', 'dm:']) expect(JSON.stringify(seenByBob)).not.toContain(hidden);
    const seenByAnn = await chat.ok(users.ann, `GET /workspaces/${workspaceId}`);
    expect(seenByAnn.channels.map((c: any) => c.id).sort()).toEqual([open, secret, dm.id].sort());

    const [listedForBob] = await chat.ok(users.bob, 'GET /workspaces');
    expect(listedForBob).toMatchObject({ id: workspaceId, _count: { channels: 2, members: 3 } });
  });

  it('成員列表帶上線狀態，不列停用的帳號', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'gone']);
    await prisma.user.update({ where: { id: users.gone }, data: { disabledAt: new Date() } });
    const members = async () =>
      Object.fromEntries(
        (await chat.ok(users.owner, `GET /workspaces/${workspaceId}/members`)).map((m: any) => [m.userId, m.online]),
      );
    expect(await members()).toEqual({ [users.owner]: false, [users.ann]: false });
    await chat.connect(users.ann);
    expect(await members()).toEqual({ [users.owner]: false, [users.ann]: true });
  });

  it('連著線時被邀請進來：不用重連就收得到同事上線；列頻道之後就在「全公司」裡收得到訊息', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann']);
    const newcomer = await seedUser(prisma, 'newcomer');
    const { username } = await prisma.user.findUniqueOrThrow({ where: { id: newcomer } });
    const socket = await chat.connect(newcomer);
    await chat.ok(users.owner, `POST /workspaces/${workspaceId}/members`, { identifier: username });
    await chat.connect(users.ann);
    expect(await socket.waitFor('presence', (e) => e.userId === users.ann)).toMatchObject({ online: true });

    const [everyone] = await channelsOf(newcomer, workspaceId);
    expect(everyone).toMatchObject({ isDefault: true, isMember: true });
    const message = await chat.send(users.ann, everyone.id, '歡迎');
    expect(await socket.waitFor('newMessage')).toEqual(message);
  });

  it('移出之後什麼都看不到；重新邀請回來，原本的頻道還在', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']);
    const secret = await chat.ok(users.ann, 'POST /channels', {
      workspaceId,
      name: 'secret',
      type: 'private',
      memberIds: [users.bob],
    });
    const { username } = await prisma.user.findUniqueOrThrow({ where: { id: users.bob } });
    await chat.ok(users.owner, `DELETE /workspaces/${workspaceId}/members/${users.bob}`);
    for (const route of [
      `GET /channels?workspaceId=${workspaceId}`,
      `GET /workspaces/${workspaceId}`,
      `GET /workspaces/${workspaceId}/members`,
      `GET /channels/${secret.id}`,
      `GET /messages/channel/${secret.id}`,
    ]) {
      expect([route, (await chat.call(users.bob, route)).status]).toEqual([route, 403]);
    }
    // 人數與名單也不再算他
    expect(await chat.ok(users.ann, `GET /channels/${secret.id}`)).toMatchObject({
      memberCount: 1,
      members: [{ userId: users.ann }],
    });

    await chat.ok(users.owner, `POST /workspaces/${workspaceId}/members`, { identifier: username });
    expect((await channelsOf(users.bob, workspaceId)).map((c) => c.id)).toContain(secret.id);
  });

  it('移出工作空間：本人的每個分頁收到 workspaceRemoved，而且排在頻道的 channelRemoved 之前；其他人不會收到', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']);
    const { workspaceId: other } = await seedWorkspace(prisma, ['x']);
    await prisma.workspaceMember.create({ data: { workspaceId: other, userId: users.bob, role: 'member' } });
    const { id } = await chat.ok(users.ann, 'POST /channels', { workspaceId, name: 'team', memberIds: [users.bob] });
    const [tab1, tab2, ann] = [await chat.connect(users.bob), await chat.connect(users.bob), await chat.connect(users.ann)];
    await chat.ok(users.owner, `DELETE /workspaces/${workspaceId}/members/${users.bob}`);

    for (const tab of [tab1, tab2]) {
      expect(await tab.waitFor('workspaceRemoved')).toEqual({ workspaceId });
      await tab.waitFor('channelRemoved', (e) => e.channelId === id);
      await tab.settle();
      expect(tab.of('workspaceRemoved')).toEqual([{ workspaceId }]);
      const order = tab.received.map((e) => e.event);
      expect(order.indexOf('workspaceRemoved')).toBeLessThan(order.indexOf('channelRemoved'));
    }
    await ann.settle();
    expect(ann.of('workspaceRemoved')).toEqual([]);
  });

  it('移出工作空間：留在頻道裡的人馬上看到人數少一個；唯一的管理員被移出，最早加入的人接手並收到通知', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob', 'cat']);
    const { id } = await chat.ok(users.ann, 'POST /channels', {
      workspaceId,
      name: 'team',
      type: 'private',
      memberIds: [users.bob, users.cat],
    });
    const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms);
    for (const [i, userId] of [users.ann, users.bob, users.cat].entries()) {
      await prisma.channelMember.updateMany({ where: { channelId: id, userId }, data: { joinedAt: at(i) } });
    }
    const [bob, cat] = [await chat.connect(users.bob), await chat.connect(users.cat)];
    await bob.clear();
    await chat.ok(users.owner, `DELETE /workspaces/${workspaceId}/members/${users.ann}`);
    expect(await cat.waitFor('channelUpdated', (c) => c.id === id)).toMatchObject({ memberCount: 2 });
    expect(await bob.waitFor('channelAdded', (c) => c.id === id)).toMatchObject({
      myRole: 'admin',
      canManage: true,
      memberCount: 2,
    });
    expect(await chat.ok(users.bob, `PATCH /channels/${id}`, { topic: '換人管' })).toMatchObject({ topic: '換人管' });
  });

  it('移出工作空間：私人頻道裡只剩他一個人，頻道就刪除，名稱可以再用；公開頻道留著', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']);
    const make = (type: string) => chat.ok(users.ann, 'POST /channels', { workspaceId, name: `solo-${type}`, type });
    const [secret, open] = [await make('private'), await make('public')];
    const dm = await chat.ok(users.ann, 'POST /channels/dm', { workspaceId, userIds: [users.bob] });
    await chat.ok(users.owner, `DELETE /workspaces/${workspaceId}/members/${users.ann}`);

    expect(await prisma.channel.findUnique({ where: { id: secret.id } })).toMatchObject({ deletedAt: expect.any(Date) });
    await chat.ok(users.bob, 'POST /channels', { workspaceId, name: secret.name, type: 'private' });
    expect(await chat.ok(users.bob, `GET /channels/${open.id}`)).toMatchObject({ memberCount: 0 });
    // 私訊不刪，也不會有人變成管理員
    expect(await prisma.channel.findUnique({ where: { id: dm.id } })).toMatchObject({ deletedAt: null });
    expect(await prisma.channelMember.count({ where: { channelId: dm.id, role: 'admin' } })).toBe(0);
  });

  it('移出工作空間的同時被拉進頻道：不管誰先，之後都收不到那個頻道的訊息', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']);
    const { username } = await prisma.user.findUniqueOrThrow({ where: { id: users.bob } });
    for (let round = 0; round < 8; round++) {
      const { id } = await chat.ok(users.ann, 'POST /channels', { workspaceId, name: `c${round}`, type: 'private' });
      const socket = await chat.connect(users.bob);
      const [removed] = await Promise.all([
        chat.call(users.owner, `DELETE /workspaces/${workspaceId}/members/${users.bob}`),
        chat.call(users.ann, `POST /channels/${id}/members`, { userIds: [users.bob] }),
      ]);
      expect(removed.status).toBe(200);
      await chat.send(users.ann, id, 'top secret');
      await socket.settle();
      expect(socket.of('newMessage')).toEqual([]);
      await socket.close();
      await chat.ok(users.owner, `POST /workspaces/${workspaceId}/members`, { identifier: username });
    }
  });
});
