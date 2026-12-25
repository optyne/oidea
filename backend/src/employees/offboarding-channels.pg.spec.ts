import { describePg, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';
import { EmployeeAdminService } from './employee-admin.service';
import { EmployeesModule } from './employees.module';

/** 離職的人待過的頻道：跟離開頻道同一套規則收拾，留下來的同事當下就看得到（規格 §5.1、§5.3）。 */
describePg('離職與頻道（真的 socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma, [EmployeesModule]);
  beforeAll(() => chat.start());
  afterAll(() => chat.stop());
  afterEach(() => chat.disconnectAll());

  const terminate = async (actorId: string, workspaceId: string, userId: string) => {
    const { email } = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const profile = await prisma.employeeProfile.create({
      data: { workspaceId, userId, email, employeeNo: `E-${userId}`, fullName: 'leaver', hireDate: new Date('2024-01-01') },
    });
    await chat.get(EmployeeAdminService).terminate(actorId, workspaceId, profile.id, { terminationDate: '2026-12-25' });
  };

  it('同事馬上看到人數少一個；唯一的管理員離職，最早加入的人接手並收到通知', async () => {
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
    await terminate(users.owner, workspaceId, users.ann);

    expect(await cat.waitFor('channelUpdated', (c) => c.id === id)).toMatchObject({ memberCount: 2 });
    expect(await bob.waitFor('channelAdded', (c) => c.id === id)).toMatchObject({ myRole: 'admin', canManage: true });
    expect(await prisma.channelMember.findMany({ where: { channelId: id }, orderBy: { joinedAt: 'asc' } })).toMatchObject([
      { userId: users.bob, role: 'admin' },
      { userId: users.cat, role: 'member' },
    ]);
  });

  it('離職的人：連線被切斷之前，每個分頁先收到他待過的每個工作空間的 workspaceRemoved；同事不會收到', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']);
    const { workspaceId: side } = await seedWorkspace(prisma, ['x']);
    await prisma.workspaceMember.create({ data: { workspaceId: side, userId: users.ann, role: 'member' } });
    const [tab1, tab2, bob] = [await chat.connect(users.ann), await chat.connect(users.ann), await chat.connect(users.bob)];
    await terminate(users.owner, workspaceId, users.ann);

    for (const tab of [tab1, tab2]) {
      await tab.closed;
      expect(tab.of('workspaceRemoved').map((e) => e.workspaceId).sort()).toEqual([workspaceId, side].sort());
    }
    await bob.settle();
    expect(bob.of('workspaceRemoved')).toEqual([]);
  });

  it('私人頻道裡只有他一個人：頻道刪除，名稱可以再用；公開頻道與私訊留著', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']);
    const make = (type: string) => chat.ok(users.ann, 'POST /channels', { workspaceId, name: `solo-${type}`, type });
    const [secret, open] = [await make('private'), await make('public')];
    const dm = await chat.ok(users.ann, 'POST /channels/dm', { workspaceId, userIds: [users.bob] });
    await terminate(users.owner, workspaceId, users.ann);

    expect(await prisma.channel.findUnique({ where: { id: secret.id } })).toMatchObject({ deletedAt: expect.any(Date) });
    await chat.ok(users.bob, 'POST /channels', { workspaceId, name: secret.name, type: 'private' });
    expect(await chat.ok(users.bob, `GET /channels/${open.id}`)).toMatchObject({ memberCount: 0 });
    expect(await prisma.channel.findUnique({ where: { id: dm.id } })).toMatchObject({ deletedAt: null });
  });
});
