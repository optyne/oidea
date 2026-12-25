import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { NotificationsService } from '../notifications/notifications.service';
import { ChatHarness } from '../realtime/testing/chat-harness';
import { MessageNotifier } from './message-notifier.service';

/** 誰會因為一則訊息收到通知（規格 §4「提及的寫法」、§5.2「通知」）。 */
describePg('提及與通知（真的 HTTP、socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma);
  let workspaceId: string;
  /** ann 管理每個頻道，bob 在裡面；cat 是同工作空間的同事，但不在頻道裡。 */
  let u: Record<'ann' | 'bob' | 'cat' | 'dan', string>;
  let channelCount = 0;

  beforeAll(async () => {
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['ann', 'bob', 'cat', 'dan']));
  });
  afterAll(() => chat.stop());
  afterEach(() => chat.disconnectAll());

  const makeChannel = async (type = 'private', memberIds = [u.bob]): Promise<{ id: string; name: string }> => {
    const name = `n${++channelCount}`;
    return chat.ok(u.ann, 'POST /channels', { workspaceId, name, type, memberIds });
  };
  const usernameOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).username;
  /** 這個人收到的、連到這個頻道的通知，新到舊。 */
  const inbox = async (userId: string, channelId: string): Promise<any[]> =>
    (await chat.ok(userId, 'GET /notifications')).filter((n: any) => n.link.startsWith(`/chat/channel/${channelId}?`));

  it('提及不在私人頻道或私訊裡的同事：沒有通知，也沒有任何內容流出去', async () => {
    const secret = await makeChannel();
    const dm = await chat.ok(u.ann, 'POST /channels/dm', { workspaceId, userIds: [u.bob] });
    const cat = await chat.connect(u.cat);
    await cat.clear();
    const mentions = `@[cat](${u.cat}) @${await usernameOf(u.cat)} @[所有人](all) 機密`;
    for (const { id } of [secret, dm]) {
      const root = await chat.send(u.ann, id, mentions);
      await chat.send(u.bob, id, mentions, { parentId: root.id });
      const plain = await chat.send(u.ann, id, '先不提');
      await chat.ok(u.ann, `PUT /messages/${plain.id}`, { content: mentions });
      expect(await inbox(u.cat, id)).toEqual([]);
      expect(await prisma.mention.count({ where: { userId: u.cat, message: { channelId: id } } })).toBe(0);
    }
    await cat.settle();
    expect(cat.received.filter((e) => e.event !== 'ws_error')).toEqual([]);
    // 同一則訊息裡，在頻道裡的 bob 照樣收到
    expect(await inbox(u.bob, secret.id)).not.toEqual([]);
  });

  it('公開頻道：同工作空間的人沒加入也會收到，別的工作空間的人不會', async () => {
    const channel = await makeChannel('public');
    const stranger = (await seedWorkspace(prisma, ['stranger'])).users.stranger;
    const cat = await chat.connect(u.cat);
    const content = `@[cat](${u.cat}) @[stranger](${stranger}) 來看`;
    const message = await chat.send(u.ann, channel.id, content);
    const expected = {
      id: expect.any(String),
      userId: u.cat,
      type: 'mention',
      title: `ann 在 #${channel.name} 提到你`,
      content: '@cat @stranger 來看',
      link: `/chat/channel/${channel.id}?messageId=${message.id}`,
      read: false,
      createdAt: expect.any(String),
    };
    const event = await cat.waitFor('notification');
    expect(event).toEqual({ notification: expected, unreadCount: expect.any(Number) });
    expect(await chat.ok(u.cat, 'GET /notifications/unread-count')).toEqual({ count: event.unreadCount });
    expect(await inbox(u.cat, channel.id)).toEqual([event.notification]);
    expect(await prisma.notification.count({ where: { userId: stranger } })).toBe(0);
  });

  it('電子郵件地址不是提及：「寄到 bob@company.com」不會通知帳號叫 company 的人', async () => {
    const { workspaceId: ws, users } = await seedWorkspace(prisma, ['ann', 'company']);
    // 測試資料庫不清空：先把上一次留下的同名帳號讓開
    await prisma.user.updateMany({ where: { username: 'company' }, data: { username: `company_${users.company}` } });
    await prisma.user.update({ where: { id: users.company }, data: { username: 'company' } });
    const channel = await chat.ok(users.ann, 'POST /channels', { workspaceId: ws, name: 'mail', memberIds: [users.company] });
    await chat.send(users.ann, channel.id, '寄到 bob@company.com');
    expect(await prisma.notification.count({ where: { userId: users.company } })).toBe(0);
    expect(await prisma.mention.count({ where: { userId: users.company } })).toBe(0);
    // 對照：真的提及照樣通知
    await chat.send(users.ann, channel.id, '寄到 @company');
    expect(await prisma.notification.count({ where: { userId: users.company } })).toBe(1);
  });

  it('所有人 = 頻道目前的成員，不含自己；同一則提到好幾次也只有一則通知', async () => {
    const channel = await makeChannel('public', [u.bob, u.dan]);
    await chat.ok(u.dan, `POST /channels/${channel.id}/leave`);
    await chat.send(u.ann, channel.id, `@[所有人](all) @[bob](${u.bob}) @${await usernameOf(u.bob)} 開會`);
    expect(await inbox(u.bob, channel.id)).toHaveLength(1);
    for (const id of [u.ann, u.cat, u.dan]) expect(await inbox(id, channel.id)).toEqual([]);
  });

  it('私訊：提到才進鈴鐺，標題寫「在私訊中提到你」', async () => {
    const dm = await chat.ok(u.cat, 'POST /channels/dm', { workspaceId, userIds: [u.dan] });
    await chat.send(u.cat, dm.id, '哈囉');
    expect(await inbox(u.dan, dm.id)).toEqual([]);
    await chat.send(u.cat, dm.id, `@[dan](${u.dan}) 在嗎`);
    expect(await inbox(u.dan, dm.id)).toMatchObject([{ type: 'mention', title: 'cat 在私訊中提到你' }]);
  });

  it('討論串有新回覆：通知主訊息作者與回覆過的人；自己、已經被提到的、看不到頻道的人不算', async () => {
    const channel = await makeChannel('private', [u.bob, u.cat, u.dan]);
    const root = await chat.send(u.ann, channel.id, '主訊息');
    const reply = (userId: string, content: string) => chat.send(userId, channel.id, content, { parentId: root.id });
    await reply(u.cat, '我先回');
    await reply(u.dan, '我也回');
    await chat.ok(u.ann, `DELETE /channels/${channel.id}/members/${u.dan}`);
    const third = await reply(u.bob, `@[cat](${u.cat}) 你看`);

    const link = `/chat/channel/${channel.id}?messageId=${third.id}&thread=${root.id}`;
    const title = `bob 在 #${channel.name} 回覆了討論串`;
    expect((await inbox(u.ann, channel.id))[0]).toMatchObject({ type: 'thread_reply', title, link, content: '@cat 你看' });
    const aboutThird = (list: any[]) => list.filter((n) => n.link === link).map((n) => n.type);
    expect(aboutThird(await inbox(u.cat, channel.id))).toEqual(['mention']);
    expect(aboutThird(await inbox(u.bob, channel.id))).toEqual([]);
    expect(await prisma.notification.count({ where: { userId: u.dan, link } })).toBe(0);
  });

  it('停用的帳號：提及、所有人、討論串都不通知；沒停用的照樣收到', async () => {
    const { workspaceId: ws, users } = await seedWorkspace(prisma, ['ann', 'gone', 'stay']);
    const channel = await chat.ok(users.ann, 'POST /channels', {
      workspaceId: ws,
      name: 'team',
      memberIds: [users.gone, users.stay],
    });
    const root = await chat.send(users.gone, channel.id, '離職前發的');
    await prisma.user.update({ where: { id: users.gone }, data: { disabledAt: new Date() } });
    const everyone = `@[所有人](all) @[gone](${users.gone}) @${await usernameOf(users.gone)}`;
    await chat.send(users.ann, channel.id, everyone);
    await chat.send(users.ann, channel.id, everyone, { parentId: root.id });
    expect(await prisma.notification.count({ where: { userId: users.gone } })).toBe(0);
    expect(await prisma.mention.count({ where: { userId: users.gone } })).toBe(0);
    expect(await inbox(users.stay, channel.id)).toHaveLength(2);
  });

  it('編輯：只通知新提到的人；先前通知裡的內容預覽跟著換；刪除訊息，通知也消失', async () => {
    const channel = await makeChannel('private', [u.bob, u.cat]);
    const message = await chat.send(u.ann, channel.id, `@[bob](${u.bob}) 薪水是十萬`);
    const [bob, cat] = [await chat.connect(u.bob), await chat.connect(u.cat)];
    const content = `@[bob](${u.bob}) @[cat](${u.cat}) 更正`;
    await chat.ok(u.ann, `PUT /messages/${message.id}`, { content });
    expect(await cat.waitFor('notification')).toMatchObject({ notification: { content: '@bob @cat 更正' } });
    await bob.settle();
    expect(bob.of('notification')).toEqual([]);
    expect(await inbox(u.bob, channel.id)).toMatchObject([{ content: '@bob @cat 更正' }]);
    expect(await inbox(u.cat, channel.id)).toHaveLength(1);

    await chat.ok(u.ann, `DELETE /messages/${message.id}`);
    expect(await inbox(u.bob, channel.id)).toEqual([]);
    expect(await inbox(u.cat, channel.id)).toEqual([]);
  });

  it('標成已讀（單則或全部）：其他分頁當下收到新的未讀數；沒有東西可標就不送', async () => {
    const channel = await makeChannel();
    await chat.ok(u.bob, 'POST /notifications/read-all');
    await chat.send(u.ann, channel.id, `@[bob](${u.bob}) 一`);
    await chat.send(u.ann, channel.id, `@[bob](${u.bob}) 二`);
    const [{ id }] = await inbox(u.bob, channel.id);
    const [tab, ann] = [await chat.connect(u.bob), await chat.connect(u.ann)];

    await chat.ok(u.bob, `PUT /notifications/${id}/read`);
    expect(await tab.waitFor('notificationsChanged')).toEqual({ unreadCount: 1 });
    await tab.clear();
    expect(await chat.ok(u.bob, 'POST /notifications/read-all')).toEqual({ count: 1 });
    expect(await tab.waitFor('notificationsChanged')).toEqual({ unreadCount: 0 });
    await tab.clear();
    expect(await chat.ok(u.bob, 'POST /notifications/read-all')).toEqual({ count: 0 });
    await tab.settle();
    await ann.settle();
    expect(tab.of('notificationsChanged')).toEqual([]);
    expect(ann.of('notificationsChanged')).toEqual([]);
  });

  it('訊息刪除連帶刪掉通知：回報少了未讀通知的人（已讀的不算），未讀數才推得出去', async () => {
    const channel = await makeChannel('private', [u.bob, u.cat]);
    const message = await chat.send(u.ann, channel.id, `@[bob](${u.bob}) @[cat](${u.cat}) 請看`);
    const [{ id }] = await inbox(u.cat, channel.id);
    await chat.ok(u.cat, `PUT /notifications/${id}/read`);
    const affected = await prisma.$transaction((tx) => chat.get(MessageNotifier).retract(tx, message));
    expect(affected).toEqual([u.bob]);
    expect(await inbox(u.bob, channel.id)).toEqual([]);
    expect(await inbox(u.cat, channel.id)).toEqual([]);

    const bob = await chat.connect(u.bob);
    await chat.get(NotificationsService).pushUnreadCount(affected);
    const { count } = await chat.ok(u.bob, 'GET /notifications/unread-count');
    expect(await bob.waitFor('notificationsChanged')).toEqual({ unreadCount: count });
  });

  it('刪除訊息：被提到的人當下收到新的未讀數；通知已經讀過的人、沒被提到的人不會收到', async () => {
    const channel = await makeChannel('private', [u.bob, u.cat, u.dan]);
    for (const id of [u.bob, u.cat]) await chat.ok(id, 'POST /notifications/read-all');
    const message = await chat.send(u.ann, channel.id, `@[bob](${u.bob}) @[cat](${u.cat}) 請看`);
    await chat.ok(u.cat, 'POST /notifications/read-all');
    const [bob, cat, dan] = [await chat.connect(u.bob), await chat.connect(u.cat), await chat.connect(u.dan)];
    expect(await chat.ok(u.bob, 'GET /notifications/unread-count')).toEqual({ count: 1 });

    await chat.ok(u.ann, `DELETE /messages/${message.id}`);
    expect(await bob.waitFor('notificationsChanged')).toEqual({ unreadCount: 0 });
    expect(await chat.ok(u.bob, 'GET /notifications/unread-count')).toEqual({ count: 0 });
    await cat.settle();
    await dan.settle();
    expect(cat.of('notificationsChanged')).toEqual([]);
    expect(dan.of('notificationsChanged')).toEqual([]);
  });

  it('通知只能看、標記自己的', async () => {
    const channel = await makeChannel();
    await chat.send(u.ann, channel.id, `@[bob](${u.bob}) hi`);
    const [{ id }] = await inbox(u.bob, channel.id);
    expect((await chat.call(u.cat, `PUT /notifications/${id}/read`)).status).toBe(404);
    expect(await inbox(u.bob, channel.id)).toMatchObject([{ read: false }]);
    expect(await chat.ok(u.bob, `PUT /notifications/${id}/read`)).toMatchObject({ id, read: true });
  });

  it('提到一個不存在的帳號、或只是長得像提及的文字，都不會出錯', async () => {
    const channel = await makeChannel();
    const stranger = await seedUser(prisma, 'nobody');
    for (const content of ['@nobody', `@[x](${stranger})`, '@[x](no-such-id)', '@[](all)', 'a@b.com', '@', '@[所有人](all']) {
      await chat.send(u.ann, channel.id, content);
    }
    expect(await prisma.notification.count({ where: { userId: stranger } })).toBe(0);
  });
});
