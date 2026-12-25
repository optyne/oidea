import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';
import { lockChannels } from './channel-tx';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 頻道、私訊與成員（規格 §5.1），從 HTTP 接口測。已讀見 read-state.pg.spec.ts。 */
describePg('頻道與私訊（真的 HTTP 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma);
  beforeAll(() => chat.start());
  afterAll(() => chat.stop());

  const listOf = (userId: string, workspaceId: string): Promise<any[]> =>
    chat.ok(userId, `GET /channels?workspaceId=${workspaceId}`);
  const defaultOf = async (userId: string, workspaceId: string) =>
    (await listOf(userId, workspaceId)).find((c) => c.isDefault);
  const memberIdsOf = async (channelId: string) =>
    (await prisma.channelMember.findMany({ where: { channelId } })).map((m) => m.userId).sort();
  const addBot = async (workspaceId: string, createdById: string) => {
    const userId = await seedUser(prisma, 'helper');
    await prisma.workspaceMember.create({ data: { workspaceId, userId } });
    await prisma.botAccount.create({
      data: { workspaceId, userId, createdById, name: 'helper', tokenHash: 'x', tokenPrefix: `bot_${userId}` },
    });
    return userId;
  };
  const disable = (userId: string) =>
    prisma.user.update({ where: { id: userId }, data: { disabledAt: new Date() } });

  describe('「全公司」頻道', () => {
    it('好幾個分頁同時第一次列頻道、同時連線：只建一個，全部成功，大家都在裡面', async () => {
      for (let round = 0; round < 3; round++) {
        const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']);
        const everyone = Object.values(users);
        const [lists] = await Promise.all([
          Promise.all([...everyone, ...everyone, ...everyone].map((id) => chat.call(id, `GET /channels?workspaceId=${workspaceId}`))),
          Promise.all(everyone.map((id) => chat.connect(id))),
        ]);
        expect(lists.filter((r) => r.status !== 200)).toEqual([]);
        const [channel, ...extra] = await prisma.channel.findMany({ where: { workspaceId } });
        expect(extra).toEqual([]);
        expect(channel).toMatchObject({ name: '全公司', type: 'public', isDefault: true });
        for (const { body } of lists) expect(body).toMatchObject([{ id: channel.id, isMember: true, memberCount: 3 }]);
        expect(await memberIdsOf(channel.id)).toEqual(everyone.sort());
      }
    });

    it('之後才加入工作空間的人，列頻道時補進來；bot 不自動加入', async () => {
      const { workspaceId, users } = await seedWorkspace(prisma, ['owner']);
      const { id } = await defaultOf(users.owner, workspaceId);
      const newcomer = await seedUser(prisma, 'newcomer');
      await prisma.workspaceMember.create({ data: { workspaceId, userId: newcomer } });
      await addBot(workspaceId, users.owner);
      expect(await defaultOf(newcomer, workspaceId)).toMatchObject({ id, isMember: true, myRole: 'member' });
      expect(await memberIdsOf(id)).toEqual([users.owner, newcomer].sort());
    });

    it('已經有同名的公開頻道：直接升級，原本建立的人不再是頻道管理員', async () => {
      const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann']);
      const old = await prisma.channel.create({
        data: { workspaceId, name: '全公司', members: { create: { userId: users.ann, role: 'admin' } } },
      });
      expect(await defaultOf(users.ann, workspaceId)).toMatchObject({ id: old.id, myRole: 'member', canManage: false });
    });

    it('同名的是私人頻道：不公開它，另外建「全公司公告」', async () => {
      const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann']);
      const secret = await prisma.channel.create({
        data: { workspaceId, name: '全公司', type: 'private', members: { create: { userId: users.ann, role: 'admin' } } },
      });
      expect(await listOf(users.owner, workspaceId)).toMatchObject([{ name: '全公司公告', isDefault: true }]);
      expect(await prisma.channel.findUnique({ where: { id: secret.id } })).toMatchObject({ type: 'private', isDefault: false });
    });

    it('不能離開、移除成員或刪除；工作空間 owner 可以改名，一般成員不行', async () => {
      const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann']);
      const { id } = await defaultOf(users.owner, workspaceId);
      const refused = { status: 400, body: { code: 'cannot_leave_default' } };
      expect(await chat.call(users.ann, `POST /channels/${id}/leave`)).toMatchObject(refused);
      expect(await chat.call(users.owner, `DELETE /channels/${id}/members/${users.ann}`)).toMatchObject(refused);
      expect(await chat.call(users.owner, `DELETE /channels/${id}`)).toMatchObject(refused);
      expect(await memberIdsOf(id)).toEqual(Object.values(users).sort());

      expect((await chat.call(users.ann, `PATCH /channels/${id}`, { name: '大家' })).status).toBe(403);
      expect(await chat.ok(users.owner, `PATCH /channels/${id}`, { name: '大家' })).toMatchObject({ name: '大家' });
      expect(await listOf(users.ann, workspaceId)).toMatchObject([{ id, name: '大家', isDefault: true }]);
    });
  });

  describe('建立與修改', () => {
    let workspaceId: string;
    let u: Record<'owner' | 'ann' | 'bob' | 'cat', string>;
    beforeAll(async () => {
      ({ workspaceId, users: u } = await seedWorkspace(prisma, ['owner', 'ann', 'bob', 'cat']));
    });

    it('名稱去掉頭尾空白與開頭的 #；建立者是管理員，指定的人一起加入', async () => {
      const created = await chat.ok(u.ann, 'POST /channels', {
        workspaceId,
        name: '  ## 行銷 ',
        description: '  活動  ',
        memberIds: [u.bob, u.bob, u.ann],
      });
      expect(created).toMatchObject({
        name: '行銷',
        displayName: '行銷',
        type: 'public',
        description: '活動',
        dmUsers: null,
        isMember: true,
        myRole: 'admin',
        canManage: true,
        memberCount: 2,
        _count: { members: 2 },
        unreadCount: 0,
        lastMessageAt: null,
      });
      expect(await memberIdsOf(created.id)).toEqual([u.ann, u.bob].sort());
      const detail = await chat.ok(u.bob, `GET /channels/${created.id}`);
      expect(detail.members.map((m: any) => [m.userId, m.role])).toEqual(
        expect.arrayContaining([[u.ann, 'admin'], [u.bob, 'member']]),
      );
      expect(detail.members[0].user).toEqual({
        id: detail.members[0].userId,
        username: expect.any(String),
        displayName: expect.any(String),
        avatarUrl: null,
        online: false,
      });
    });

    it.each([
      ['空白', '   '],
      ['只有 #', '##'],
      ['太長', '字'.repeat(51)],
      ['dm: 開頭', 'dm:abc'],
      ['dm: 開頭（大寫、前面有 #）', '#DM:abc'],
      ['不是字串', { evil: 1 }],
    ])('名稱不合規定（%s）→ 400', async (_label, name) => {
      expect((await chat.call(u.ann, 'POST /channels', { workspaceId, name })).status).toBe(400);
    });

    it('不能用這個接口建私訊；不是工作空間成員不能建', async () => {
      expect((await chat.call(u.ann, 'POST /channels', { workspaceId, name: 'x', type: 'dm' })).status).toBe(400);
      const outsider = await seedUser(prisma, 'outsider');
      expect((await chat.call(outsider, 'POST /channels', { workspaceId, name: 'x' })).status).toBe(403);
    });

    it('同時建同名頻道：只有一個成功，其他回 channel_name_taken', async () => {
      const results = await Promise.all(
        [u.ann, u.bob, u.cat, u.ann, u.bob].map((id) => chat.call(id, 'POST /channels', { workspaceId, name: '搶名稱' })),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of results.filter((x) => x.status !== 201)) {
        expect(r).toMatchObject({ status: 409, body: { code: 'channel_name_taken' } });
      }
    });

    it('刪除後名稱可以再用，改名也是', async () => {
      const first = await chat.ok(u.ann, 'POST /channels', { workspaceId, name: '專案甲' });
      const other = await chat.ok(u.ann, 'POST /channels', { workspaceId, name: '專案乙' });
      const rename = { name: '專案甲' };
      expect(await chat.call(u.ann, `PATCH /channels/${other.id}`, rename)).toMatchObject({
        status: 409,
        body: { code: 'channel_name_taken' },
      });
      await chat.ok(u.ann, `DELETE /channels/${first.id}`);
      expect((await chat.call(u.ann, `GET /channels/${first.id}`)).status).toBe(404);
      expect(await chat.ok(u.ann, `PATCH /channels/${other.id}`, rename)).toMatchObject(rename);
      // 舊版刪除時沒有讓出名稱的頻道，也擋不住新的
      await prisma.channel.create({ data: { workspaceId, name: '舊頻道', deletedAt: new Date() } });
      expect(await chat.ok(u.ann, 'POST /channels', { workspaceId, name: '舊頻道' })).toMatchObject({ name: '舊頻道' });
    });

    it('改說明、主題：沒帶的欄位不動，清空變成 null；頻道裡的人收到 channelUpdated', async () => {
      const { id } = await chat.ok(u.ann, 'POST /channels', { workspaceId, name: '產品', memberIds: [u.bob] });
      const bob = await chat.connect(u.bob);
      await bob.clear();
      await chat.ok(u.ann, `PATCH /channels/${id}`, { description: '說明', topic: '本週主題' });
      expect(await chat.ok(u.ann, `PATCH /channels/${id}`, { topic: '' })).toMatchObject({ description: '說明', topic: null });
      await bob.settle();
      expect(bob.of('channelUpdated')).toEqual([
        { id, name: '產品', description: '說明', topic: '本週主題', memberCount: 2 },
        { id, name: '產品', description: '說明', topic: null, memberCount: 2 },
      ]);
      expect((await chat.call(u.bob, `PATCH /channels/${id}`, { topic: 'x' })).status).toBe(403);
      expect((await chat.call(u.ann, `PATCH /channels/${id}`, { name: null })).status).toBe(400);
    });

    it('工作空間 owner 能管理公開頻道；私人頻道不在裡面就看不到也管不到', async () => {
      const open = await chat.ok(u.ann, 'POST /channels', { workspaceId, name: '公開的' });
      const secret = await chat.ok(u.ann, 'POST /channels', { workspaceId, name: '私人的', type: 'private' });
      expect(await chat.ok(u.owner, `PATCH /channels/${open.id}`, { topic: 'by owner' })).toMatchObject({
        canManage: true,
        isMember: false,
      });
      expect((await chat.call(u.owner, `PATCH /channels/${secret.id}`, { topic: 'x' })).status).toBe(403);
      expect((await chat.call(u.owner, `DELETE /channels/${secret.id}`)).status).toBe(403);
    });
  });

  describe('私訊', () => {
    it('兩個人同時對彼此開私訊、各按好幾次：全部成功，而且是同一個', async () => {
      for (let round = 0; round < 3; round++) {
        const { workspaceId, users } = await seedWorkspace(prisma, ['ann', 'bob']);
        const open = (from: string, to: string) => chat.call(from, 'POST /channels/dm', { workspaceId, userIds: [to] });
        const results = await Promise.all(
          Array.from({ length: 10 }, (_, i) => (i % 2 ? open(users.ann, users.bob) : open(users.bob, users.ann))),
        );
        expect(results.filter((r) => r.status !== 201)).toEqual([]);
        expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
        expect(await prisma.channel.count({ where: { workspaceId, type: 'dm' } })).toBe(1);
        expect(await memberIdsOf(results[0].body.id)).toEqual([users.ann, users.bob].sort());
      }
    });

    it('八個人的私訊，選人的順序相反、同時按：全部成功', async () => {
      const { workspaceId, users } = await seedWorkspace(prisma, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
      const everyone = Object.values(users).sort();
      const open = ([from, ...userIds]: string[]) => chat.call(from, 'POST /channels/dm', { workspaceId, userIds });
      const { id } = (await open(everyone)).body;
      for (let round = 0; round < 5; round++) {
        // 成員列清空，每個請求都要重新寫入
        await prisma.channelMember.deleteMany({ where: { channelId: id } });
        const results = await Promise.all(
          Array.from({ length: 10 }, (_, i) => open(i % 2 ? everyone : [...everyone].reverse())),
        );
        expect(results.filter((r) => r.status !== 201)).toEqual([]);
        expect(await memberIdsOf(id)).toEqual(everyone);
      }
    });

    it('名稱是對方的名字；多人私訊跟選人的順序無關', async () => {
      const { workspaceId, users } = await seedWorkspace(prisma, ['ann', 'bob', 'cat']);
      const dm = await chat.ok(users.ann, 'POST /channels/dm', { workspaceId, userIds: [users.bob] });
      expect(dm).toMatchObject({
        type: 'dm',
        displayName: 'bob',
        dmUsers: [{ id: users.bob, displayName: 'bob', online: false }],
        canManage: false,
        memberCount: 2,
      });
      const fromBob = (await listOf(users.bob, workspaceId)).find((c) => c.id === dm.id);
      expect(fromBob).toMatchObject({ displayName: 'ann', dmUsers: [{ id: users.ann }] });

      const group = await chat.ok(users.ann, 'POST /channels/dm', { workspaceId, userIds: [users.cat, users.bob] });
      expect(group).toMatchObject({ displayName: 'bob、cat', memberCount: 3 });
      expect(group.id).not.toBe(dm.id);
      const again = await chat.ok(users.cat, 'POST /channels/dm', {
        workspaceId,
        userIds: [users.bob, users.ann, users.bob, users.cat],
      });
      expect(again.id).toBe(group.id);
    });

    it('對象不對 → invalid_members，什麼都不建', async () => {
      const seeded = await seedWorkspace(prisma, ['ann', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'gone']);
      const { ann, gone, ...rest } = seeded.users;
      await disable(gone);
      const outsider = await seedUser(prisma, 'outsider');
      const tries = [[ann], [outsider], [rest.b1, outsider], [gone], ['no-such-user'], Object.values(rest)];
      for (const userIds of tries) {
        const res = await chat.call(ann, 'POST /channels/dm', { workspaceId: seeded.workspaceId, userIds });
        expect(res).toMatchObject({ status: 400, body: { code: 'invalid_members' } });
      }
      expect(await prisma.channel.count({ where: { workspaceId: seeded.workspaceId } })).toBe(0);
      const seven = Object.values(rest).slice(0, 7);
      const biggest = await chat.ok(ann, 'POST /channels/dm', { workspaceId: seeded.workspaceId, userIds: seven });
      expect(biggest.memberCount).toBe(8);
    });

    it('私訊的成員與設定不能改', async () => {
      const { workspaceId, users } = await seedWorkspace(prisma, ['ann', 'bob', 'cat']);
      const { id } = await chat.ok(users.ann, 'POST /channels/dm', { workspaceId, userIds: [users.bob] });
      const refused = { status: 400, body: { code: 'cannot_modify_dm' } };
      expect(await chat.call(users.ann, `PATCH /channels/${id}`, { name: 'x' })).toMatchObject(refused);
      expect(await chat.call(users.ann, `DELETE /channels/${id}`)).toMatchObject(refused);
      expect(await chat.call(users.ann, `POST /channels/${id}/leave`)).toMatchObject(refused);
      expect(await chat.call(users.ann, `POST /channels/${id}/members`, { userIds: [users.cat] })).toMatchObject(refused);
      expect(await chat.call(users.ann, `DELETE /channels/${id}/members/${users.bob}`)).toMatchObject(refused);
      expect(await memberIdsOf(id)).toEqual([users.ann, users.bob].sort());
    });

    it('同事離職、成員列被清掉之後，私訊還認得出是誰', async () => {
      const { workspaceId, users } = await seedWorkspace(prisma, ['ann', 'bob']);
      const { id } = await chat.ok(users.ann, 'POST /channels/dm', { workspaceId, userIds: [users.bob] });
      await chat.send(users.bob, id, '再見');
      await prisma.channelMember.deleteMany({ where: { userId: users.bob } });
      await prisma.workspaceMember.deleteMany({ where: { userId: users.bob } });
      await disable(users.bob);
      const listed = (await listOf(users.ann, workspaceId)).find((c) => c.id === id);
      expect(listed).toMatchObject({ displayName: 'bob', dmUsers: [{ id: users.bob, online: false }], memberCount: 1 });
    });
  });

  describe('知道 id 也進不去別人的地方', () => {
    /** ann 的視角：這些頻道都存在，但她都不該碰得到。 */
    const foreign: Array<[string, string]> = [];
    let ann: string;
    let bob: string;
    let workspaceId: string;

    beforeAll(async () => {
      const home = await seedWorkspace(prisma, ['bob', 'cat', 'ann']);
      ({ ann, bob } = home.users);
      workspaceId = home.workspaceId;
      const dm = await chat.ok(bob, 'POST /channels/dm', { workspaceId, userIds: [home.users.cat] });
      const secret = await chat.ok(bob, 'POST /channels', { workspaceId, name: 'secret', type: 'private' });
      const elsewhere = await seedWorkspace(prisma, ['stranger']);
      const open = await chat.ok(elsewhere.users.stranger, 'POST /channels', {
        workspaceId: elsewhere.workspaceId,
        name: 'open',
      });
      await chat.send(bob, dm.id, 'confidential');
      await chat.send(bob, secret.id, 'confidential');
      await chat.send(elsewhere.users.stranger, open.id, 'confidential');
      foreign.push(['別人的私訊', dm.id], ['沒加入的私人頻道', secret.id], ['別的工作空間的公開頻道', open.id]);
    });

    it('每一個用到頻道 id 的接口都回 403，不透露任何內容，也沒有因此變成成員', async () => {
      const socket = await chat.connect(ann);
      for (const [label, id] of foreign) {
        const before = await memberIdsOf(id);
        const [message] = await prisma.message.findMany({ where: { channelId: id } });
        const attempts: Array<[string, unknown?]> = [
          [`GET /channels/${id}`],
          [`PATCH /channels/${id}`, { topic: 'x' }],
          [`DELETE /channels/${id}`],
          [`POST /channels/${id}/join`],
          [`POST /channels/${id}/leave`],
          [`POST /channels/${id}/members`, { userIds: [ann] }],
          [`DELETE /channels/${id}/members/${before[0]}`],
          [`POST /channels/${id}/read`, {}],
          [`POST /messages`, { channelId: id, content: 'x' }],
          [`POST /messages/broadcast`, { channelIds: [id], content: 'x' }],
          [`GET /messages/channel/${id}`],
          [`GET /messages/channel/${id}?around=${message.id}`],
          [`GET /messages/channel/${id}/pinned`],
          [`GET /messages/search/${id}?q=c`],
          [`GET /messages/thread/${message.id}`],
          [`GET /messages/${message.id}`],
          [`PUT /messages/${message.id}`, { content: 'x' }],
          [`DELETE /messages/${message.id}`],
          [`POST /messages/${message.id}/reactions`, { emoji: '👍' }],
          [`DELETE /messages/${message.id}/reactions/x`],
          [`PUT /messages/${message.id}/pin`],
          [`PUT /messages/${message.id}/unpin`],
          [`POST /messages/${message.id}/convert-to-task`, { projectId: 'p', columnId: 'c' }],
        ];
        for (const [route, body] of attempts) {
          const res = await chat.call(ann, route, body);
          expect([label, route, res.status]).toEqual([label, route, 403]);
          expect(JSON.stringify(res.body)).not.toContain('confidential');
        }
        expect(await socket.request('joinChannel', id)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
        expect(await memberIdsOf(id)).toEqual(before);
        expect(await prisma.message.findMany({ where: { channelId: id } })).toEqual([message]);
      }
      expect((await listOf(ann, workspaceId)).map((c) => c.id)).not.toEqual(
        expect.arrayContaining([expect.stringMatching(foreign.map(([, id]) => id).join('|'))]),
      );
    });

    it('列別的工作空間的頻道 → 403；沒帶 workspaceId → 400，不會變成不設條件', async () => {
      const { workspaceId: other } = await seedWorkspace(prisma, ['stranger']);
      expect((await chat.call(ann, `GET /channels?workspaceId=${other}`)).status).toBe(403);
      expect((await chat.call(ann, `GET /channels?workspaceId=${workspaceId}&workspaceId=${other}`)).status).toBe(403);
      expect((await chat.call(ann, 'GET /channels')).status).toBe(400);
      expect((await chat.call(ann, 'GET /channels?workspaceId=')).status).toBe(400);
    });
  });

  describe('加入、離開與移除', () => {
    let workspaceId: string;
    let u: Record<'owner' | 'ann' | 'bob' | 'cat', string>;
    beforeAll(async () => {
      ({ workspaceId, users: u } = await seedWorkspace(prisma, ['owner', 'ann', 'bob', 'cat']));
    });
    let count = 0;
    const make = async (creator: string, memberIds: string[], type: 'public' | 'private' = 'private') =>
      (await chat.ok(creator, 'POST /channels', { workspaceId, name: `c${++count}`, type, memberIds })).id as string;
    /** 讓「最早加入」的順序固定。 */
    const joinedInOrder = async (channelId: string, userIds: string[]) => {
      for (const [i, userId] of userIds.entries()) {
        await prisma.channelMember.update({
          where: { channelId_userId: { channelId, userId } },
          data: { joinedAt: new Date(Date.UTC(2026, 0, 1 + i)) },
        });
      }
    };

    it('公開頻道自己就能加入，同時按好幾次也不算錯', async () => {
      const id = await make(u.ann, [], 'public');
      const results = await Promise.all([1, 2, 3, 4].map(() => chat.call(u.bob, `POST /channels/${id}/join`)));
      expect(results.filter((r) => r.status !== 201)).toEqual([]);
      expect(results[0].body).toMatchObject({ id, isMember: true, myRole: 'member', memberCount: 2 });
      expect(await memberIdsOf(id)).toEqual([u.ann, u.bob].sort());
    });

    it('頻道成員都能拉人；沒加入公開頻道的人不行；名單裡有一個不對就整批不加', async () => {
      const id = await make(u.ann, [u.bob], 'public');
      expect((await chat.call(u.cat, `POST /channels/${id}/members`, { userIds: [u.owner] })).status).toBe(403);
      const outsider = await seedUser(prisma, 'outsider');
      const refused = await chat.call(u.bob, `POST /channels/${id}/members`, { userIds: [u.cat, outsider] });
      expect(refused).toMatchObject({ status: 400, body: { code: 'invalid_members' } });
      expect(await memberIdsOf(id)).toEqual([u.ann, u.bob].sort());

      const detail = await chat.ok(u.bob, `POST /channels/${id}/members`, { userIds: [u.cat, u.ann] });
      expect(detail.members.map((m: any) => m.userId).sort()).toEqual([u.ann, u.bob, u.cat].sort());
      expect(detail.members.find((m: any) => m.userId === u.ann).role).toBe('admin');
    });

    it('只有能管理的人可以移除別人；移除自己等於離開', async () => {
      const id = await make(u.ann, [u.bob, u.cat]);
      expect((await chat.call(u.bob, `DELETE /channels/${id}/members/${u.cat}`)).status).toBe(403);
      const detail = await chat.ok(u.ann, `DELETE /channels/${id}/members/${u.cat}`);
      expect(detail).toMatchObject({ id, memberCount: 2 });
      // 移除自己不必能管理，回的一樣是 ChannelDetail：離開那一刻的樣子，自己已經不在裡面
      const left = await chat.ok(u.bob, `DELETE /channels/${id}/members/${u.bob}`);
      expect(left).toMatchObject({ id, isMember: false, myRole: null, canManage: false, memberCount: 1 });
      expect(left.members).toMatchObject([{ userId: u.ann, role: 'admin' }]);
      expect(await memberIdsOf(id)).toEqual([u.ann]);
      expect((await chat.call(u.bob, `GET /channels/${id}`)).status).toBe(403);
    });

    it('移除自己：唯一的管理員走了，回傳裡看得到誰接手；最後一個人走了頻道就刪掉，照樣回 ChannelDetail', async () => {
      const id = await make(u.ann, [u.bob]);
      await joinedInOrder(id, [u.ann, u.bob]);
      const left = await chat.ok(u.ann, `DELETE /channels/${id}/members/${u.ann}`);
      expect(left).toMatchObject({ id, isMember: false, memberCount: 1, members: [{ userId: u.bob, role: 'admin' }] });

      const last = await chat.ok(u.bob, `DELETE /channels/${id}/members/${u.bob}`);
      expect(last).toMatchObject({ id, isMember: false, memberCount: 0, members: [], _count: { members: 0 } });
      expect(await prisma.channel.findUnique({ where: { id } })).toMatchObject({ deletedAt: expect.any(Date) });
    });

    it('正被移出私人頻道的人同時按「加入」：加不回去', async () => {
      const id = await make(u.ann, [u.bob]);
      let joining!: Promise<{ status: number }>;
      // 跟移除成員一樣先鎖住頻道，停在 commit 之前，讓「加入」撞進來
      await prisma.$transaction(async (tx) => {
        await lockChannels(tx, [id]);
        await tx.channelMember.deleteMany({ where: { channelId: id, userId: u.bob } });
        joining = chat.call(u.bob, `POST /channels/${id}/join`);
        await sleep(200);
      });
      expect((await joining).status).toBe(403);
      expect(await memberIdsOf(id)).toEqual([u.ann]);
    });

    it('最後一個管理員離開：最早加入的人接手（停用的帳號跳過）', async () => {
      const seeded = await seedWorkspace(prisma, ['ann', 'gone', 'bob', 'cat']);
      const { ann, gone, bob, cat } = seeded.users;
      const { id } = await chat.ok(ann, 'POST /channels', {
        workspaceId: seeded.workspaceId,
        name: 'team',
        type: 'private',
        memberIds: [gone, bob, cat],
      });
      await joinedInOrder(id, [ann, gone, bob, cat]);
      await disable(gone);
      await chat.ok(ann, `POST /channels/${id}/leave`);
      expect(await chat.ok(bob, `GET /channels/${id}`)).toMatchObject({ myRole: 'admin', canManage: true });
      expect(await chat.ok(cat, `GET /channels/${id}`)).toMatchObject({ myRole: 'member', canManage: false });
    });

    it('接手管理的人當下就收到自己的新摘要（canManage），不用等重連；其他人不會收到', async () => {
      const id = await make(u.ann, [u.bob, u.cat]);
      await joinedInOrder(id, [u.ann, u.bob, u.cat]);
      const [bob, cat] = [await chat.connect(u.bob), await chat.connect(u.cat)];
      await chat.ok(u.ann, `POST /channels/${id}/leave`);
      expect(await bob.waitFor('channelAdded', (c) => c.id === id)).toMatchObject({
        myRole: 'admin',
        canManage: true,
        memberCount: 2,
      });
      await cat.settle();
      expect(cat.of('channelAdded')).toEqual([]);

      // 被管理員移出也一樣：owner 以工作空間管理員的身分把唯一的頻道管理員 bob 移出，cat 接手
      await chat.ok(u.bob, `POST /channels/${id}/members`, { userIds: [u.owner] });
      await chat.ok(u.owner, `DELETE /channels/${id}/members/${u.bob}`);
      expect(await cat.waitFor('channelAdded', (c) => c.id === id)).toMatchObject({ myRole: 'admin', canManage: true });
      await chat.disconnectAll();
    });

    it('兩個管理員同時離開：不會留下沒有管理員的頻道', async () => {
      for (let round = 0; round < 5; round++) {
        const id = await make(u.ann, [u.bob, u.cat]);
        await prisma.channelMember.updateMany({ where: { channelId: id, userId: u.bob }, data: { role: 'admin' } });
        await Promise.all([chat.ok(u.ann, `POST /channels/${id}/leave`), chat.ok(u.bob, `POST /channels/${id}/leave`)]);
        expect(await prisma.channelMember.findMany({ where: { channelId: id } })).toMatchObject([
          { userId: u.cat, role: 'admin' },
        ]);
      }
    });

    it('私人頻道最後一個人離開就刪除，名稱可以再用；公開頻道留著', async () => {
      const secret = await make(u.ann, []);
      const { name } = await prisma.channel.findUniqueOrThrow({ where: { id: secret } });
      await chat.ok(u.ann, `POST /channels/${secret}/leave`);
      expect(await prisma.channel.findUnique({ where: { id: secret } })).toMatchObject({ deletedAt: expect.any(Date) });
      await chat.ok(u.bob, 'POST /channels', { workspaceId, name });

      const open = await make(u.ann, [], 'public');
      await chat.ok(u.ann, `POST /channels/${open}/leave`);
      expect(await chat.ok(u.bob, `GET /channels/${open}`)).toMatchObject({ memberCount: 0, isMember: false });
    });

    it('唯一的管理員離職後，私人頻道由最早加入的人接手', async () => {
      const seeded = await seedWorkspace(prisma, ['boss', 'bob', 'cat']);
      const { boss, bob, cat } = seeded.users;
      const { id } = await chat.ok(boss, 'POST /channels', {
        workspaceId: seeded.workspaceId,
        name: 'team',
        type: 'private',
        memberIds: [bob, cat],
      });
      await joinedInOrder(id, [boss, bob, cat]);
      await disable(boss);
      const socket = await chat.connect(bob);
      await listOf(cat, seeded.workspaceId);
      expect(await chat.ok(bob, `GET /channels/${id}`)).toMatchObject({ canManage: true, memberCount: 2 });
      expect(await socket.waitFor('channelAdded', (c) => c.id === id)).toMatchObject({ canManage: true });
      await chat.disconnectAll();
    });
  });

  it('停用的帳號：不會被拉進頻道、不算人數、不出現在成員名單', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['ann', 'bob', 'gone']);
    const before = await chat.ok(users.ann, 'POST /channels', { workspaceId, name: 'old', memberIds: [users.gone] });
    await disable(users.gone);

    const everyone = await defaultOf(users.ann, workspaceId);
    expect(everyone.memberCount).toBe(2);
    expect(await memberIdsOf(everyone.id)).toEqual([users.ann, users.bob].sort());

    const invalid = { status: 400, body: { code: 'invalid_members' } };
    const target = await chat.ok(users.ann, 'POST /channels', { workspaceId, name: 'new' });
    const create = { workspaceId, name: 'new2', memberIds: [users.gone] };
    expect(await chat.call(users.ann, 'POST /channels', create)).toMatchObject(invalid);
    expect(
      await chat.call(users.ann, `POST /channels/${target.id}/members`, { userIds: [users.gone] }),
    ).toMatchObject(invalid);
    expect(await chat.call(users.ann, 'POST /channels/dm', { workspaceId, userIds: [users.gone] })).toMatchObject(invalid);

    const detail = await chat.ok(users.ann, `GET /channels/${before.id}`);
    expect(detail.memberCount).toBe(1);
    expect(detail.members.map((m: any) => m.userId)).toEqual([users.ann]);
  });
});
