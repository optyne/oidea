import { ChannelAccessService } from '../channels/channel-access.service';
import { DefaultChannelService } from '../channels/default-channel.service';
import { describePg, seedWorkspace } from '../common/testing/pg';
import { WS_ERROR_EVENT } from '../common/ws-response';
import { RealtimeService } from '../realtime/realtime.service';
import { ChatHarness } from '../realtime/testing/chat-harness';

/** 預設 namespace 收的指令：連線、舊前端的 joinChannel／sendMessage、輸入中。房間與事件見 realtime.pg.spec.ts。 */
describePg('MessagesGateway（真的 socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma);
  /** left 還有頻道成員的列，但已經被移出工作空間。 */
  let u: Record<'owner' | 'member' | 'other' | 'outsider' | 'left', string>;
  let channels: Record<'team' | 'deleted' | 'missing', string>;

  beforeAll(async () => {
    await chat.start();
    const { workspaceId, users } = await seedWorkspace(prisma, ['owner', 'member', 'other', 'outsider', 'left']);
    u = users;
    const make = async (name: string) =>
      (
        await chat.ok(u.member, 'POST /channels', {
          workspaceId,
          name,
          type: 'private',
          memberIds: [u.other, u.left],
        })
      ).id;
    channels = { team: await make('team'), deleted: await make('deleted'), missing: 'no-such-channel' };
    await chat.ok(u.member, `DELETE /channels/${channels.deleted}`);
    await chat.ok(u.owner, `DELETE /workspaces/${workspaceId}/members/${u.left}`);
  });
  afterAll(() => chat.stop());
  afterEach(() => jest.restoreAllMocks());

  describe('連線', () => {
    it('放不進房間時關掉連線，讓客戶端重連，不留下一條收不到事件的連線', async () => {
      jest.spyOn(chat.get(RealtimeService), 'admit').mockRejectedValueOnce(new Error('database down'));
      const socket = chat.open(u.member);
      await socket.closed;
      expect(socket.of('ready')).toEqual([]);
    });

    it('補「全公司」頻道失敗不影響連線', async () => {
      jest.spyOn(chat.get(DefaultChannelService), 'ensureForUser').mockRejectedValueOnce(new Error('database down'));
      const socket = await chat.connect(u.member);
      expect(await socket.request('joinChannel', channels.team)).toEqual({ ok: true });
    });
  });

  describe('joinChannel', () => {
    it('成員 → ack ok', async () => {
      const socket = await chat.connect(u.member);
      expect(await socket.request('joinChannel', channels.team)).toEqual({ ok: true });
    });

    it.each([
      ['非頻道成員', 'outsider', 'team', 'forbidden'],
      ['頻道成員但已被移出工作空間', 'left', 'team', 'forbidden'],
      ['頻道不存在', 'member', 'missing', 'not_found'],
      ['頻道已刪除', 'member', 'deleted', 'not_found'],
    ] as const)('%s → 拒絕並送 ws_error，之後也收不到訊息', async (_label, who, channel, code) => {
      const socket = await chat.connect(u[who]);
      expect(await socket.request('joinChannel', channels[channel])).toMatchObject({ ok: false, error: { code } });
      expect(socket.of(WS_ERROR_EVENT)).toEqual([expect.objectContaining({ event: 'joinChannel', code })]);
      if (who === 'member') return;
      await chat.send(u.member, channels.team, 'members only');
      await socket.settle();
      expect(socket.of('newMessage')).toEqual([]);
    });

    it('channelId 不是字串 → bad_request，不查資料庫', async () => {
      const lookup = jest.spyOn(chat.get(ChannelAccessService), 'assertCanPost');
      const socket = await chat.connect(u.member);
      const reply = await socket.request('joinChannel', { evil: true });
      expect(reply).toMatchObject({ ok: false, error: { code: 'bad_request' } });
      expect(lookup).not.toHaveBeenCalled();
    });
  });

  describe('sendMessage', () => {
    it('成員 → 建立訊息；ack、廣播、REST 三邊的內容相同', async () => {
      const [sender, receiver] = [await chat.connect(u.member), await chat.connect(u.other)];
      const ack = await sender.request('sendMessage', { channelId: channels.team, content: 'hi', type: 'text' });
      expect(ack).toMatchObject({ ok: true, message: { senderId: u.member, content: 'hi' } });
      expect(await receiver.waitFor('newMessage')).toEqual(ack.message);
      expect(await chat.ok(u.other, `GET /messages/${ack.message.id}`)).toEqual(ack.message);
    });

    it.each([
      ['非成員', 'outsider'],
      ['已被移出工作空間', 'left'],
    ] as const)('%s → 拒絕，不建立訊息', async (_label, who) => {
      const socket = await chat.connect(u[who]);
      const ack = await socket.request('sendMessage', { channelId: channels.team, content: 'hi' });
      expect(ack).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      expect(await prisma.message.count({ where: { senderId: u[who] } })).toBe(0);
    });

    it.each([
      ['沒有內容', { content: '   ' }],
      ['內容不是字串', { content: { $ne: null } }],
      ['clientId 不是字串', { content: 'hi', clientId: 7 }],
      ['不能自己發系統訊息', { content: 'hi', type: 'system' }],
    ])('%s → bad_request', async (_label, payload) => {
      const socket = await chat.connect(u.member);
      const ack = await socket.request('sendMessage', { channelId: channels.team, ...payload });
      expect(ack).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    });
  });

  describe('typing / stopTyping', () => {
    it('轉給頻道裡的其他人，帶顯示名稱；自己的其他分頁不會收到', async () => {
      const [typing, ownTab, other] = [
        await chat.connect(u.member),
        await chat.connect(u.member),
        await chat.connect(u.other),
      ];
      const payload = { userId: u.member, displayName: 'member', channelId: channels.team };
      expect(await typing.request('typing', { channelId: channels.team })).toEqual({ ok: true });
      expect(await typing.request('stopTyping', { channelId: channels.team })).toEqual({ ok: true });
      expect(await other.waitFor('userTyping')).toEqual(payload);
      expect(await other.waitFor('userStopTyping')).toEqual(payload);
      await ownTab.settle();
      expect([...ownTab.of('userTyping'), ...ownTab.of('userStopTyping')]).toEqual([]);
    });

    it('不在頻道裡 → 拒絕，不轉發', async () => {
      const [outsider, member] = [await chat.connect(u.outsider), await chat.connect(u.member)];
      for (const event of ['typing', 'stopTyping']) {
        const ack = await outsider.request(event, { channelId: channels.team });
        expect(ack).toMatchObject({ ok: false, error: { code: 'forbidden' } });
      }
      await member.settle();
      expect([...member.of('userTyping'), ...member.of('userStopTyping')]).toEqual([]);
    });
  });
});
