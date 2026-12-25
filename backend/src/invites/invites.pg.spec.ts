import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';
import { InvitesModule } from './invites.module';

/** 用邀請連結加入工作空間，跟被管理員直接加進來一樣要同步即時連線（規格 §5.3）。 */
describePg('邀請連結與即時連線（真的 HTTP、socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma, [InvitesModule]);
  beforeAll(() => chat.start());
  afterAll(() => chat.stop());
  afterEach(() => chat.disconnectAll());

  it('連著線時接受邀請：不用重連、也不用先列頻道，就收得到這個工作空間的同事上線', async () => {
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'ann']);
    const newcomer = await seedUser(prisma, 'newcomer');
    const socket = await chat.connect(newcomer);
    const { token } = await chat.ok(users.owner, `POST /workspaces/${workspaceId}/invites`, {});
    expect(await chat.ok(newcomer, `POST /invites/${token}/accept`)).toMatchObject({ workspaceId, alreadyMember: false });

    await chat.connect(users.ann);
    expect(await socket.waitFor('presence', (e) => e.userId === users.ann)).toMatchObject({ online: true });
  });
});
