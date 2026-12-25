import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { randomUUID } from 'crypto';
import { AiModule } from '../ai/ai.module';
import { AutomationEngine } from '../automation/automation.engine';
import { AutomationModule } from '../automation/automation.module';
import { BotsModule } from '../bots/bots.module';
import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';
import { ScheduledMessagesModule } from '../scheduled-messages/scheduled-messages.module';
import { ScheduledMessagesScheduler } from '../scheduled-messages/scheduled-messages.scheduler';

/** bot、排程、自動化、AI 發的訊息跟一般訊息走同一條路：同一種格式、同樣的廣播與權限。 */
describePg('不是從聊天畫面發出的訊息（真的 HTTP、socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma, [BotsModule, ScheduledMessagesModule, AutomationModule, AiModule]);
  let workspaceId: string;
  let u: Record<'owner' | 'ann' | 'bob', string>;
  let channelCount = 0;

  /** 假的模型服務：`answer` 決定回什麼，null 表示服務壞掉。 */
  let answer: string | null = 'AI 的回答';
  const prompts: any[] = [];
  const model = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      prompts.push(JSON.parse(body));
      res.writeHead(answer === null ? 500 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: answer } }] }));
    });
  });
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
    process.env.AI_ENABLED = 'true';
    process.env.AI_MODEL = 'fake';
    process.env.AI_BASE_URL = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']));
  });
  afterAll(async () => {
    await chat.stop();
    await new Promise((resolve) => model.close(resolve));
    process.env = originalEnv;
  });
  beforeEach(() => {
    answer = 'AI 的回答';
    prompts.length = 0;
  });
  afterEach(() => chat.disconnectAll());

  const makeChannel = async (type = 'private', memberIds = [u.bob]): Promise<string> => {
    const name = `s${++channelCount}`;
    return (await chat.ok(u.ann, 'POST /channels', { workspaceId, name, type, memberIds })).id;
  };
  const inbox = async (userId: string, channelId: string): Promise<any[]> =>
    (await chat.ok(userId, 'GET /notifications')).filter((n: any) => n.link.includes(channelId));

  describe('bot', () => {
    let bot: { botUserId: string; token: string };
    beforeAll(async () => {
      bot = await chat.ok(u.owner, `POST /workspaces/${workspaceId}/bots`, { name: '部署通知' });
    });
    const asBot = (route: string, body?: unknown) => chat.callWith(bot.token, route, body);

    it('在頻道裡就能發：回應、事件、REST 的內容相同，會通知被提到的人，不觸發 AI', async () => {
      const channelId = await makeChannel('private', [u.bob, bot.botUserId]);
      const bob = await chat.connect(u.bob);
      const content = `@[bob](${u.bob}) @ai 部署完成`;
      const { status, body } = await asBot('POST /bot/messages', { channelId, content, metadata: { build: 7 } });
      expect(status).toBe(201);
      expect(body).toMatchObject({ content, metadata: { build: 7 }, sender: { displayName: '部署通知' } });
      expect(await bob.waitFor('newMessage')).toEqual(body);
      expect(await chat.ok(u.bob, `GET /messages/${body.id}`)).toEqual(body);
      expect(await inbox(u.bob, channelId)).toMatchObject([{ type: 'mention' }]);
      expect(prompts).toEqual([]);

      const removed = await chat.send(u.ann, channelId, '刪掉的');
      await chat.ok(u.ann, `DELETE /messages/${removed.id}`);
      expect(await asBot(`GET /bot/channels/${channelId}/messages?limit=abc`)).toEqual({ status: 200, body: [body] });
      expect((await asBot(`GET /bot/channels/${channelId}/messages?after=${body.createdAt}`)).body).toEqual([]);
    });

    it('不在的頻道讀不到也發不了；被移出之後也是；「全公司」不會自動有它', async () => {
      const secret = await makeChannel();
      const used = await makeChannel('private', [bot.botUserId]);
      await chat.ok(u.ann, `DELETE /channels/${used}/members/${bot.botUserId}`);
      const [everyone] = await chat.ok(u.ann, `GET /channels?workspaceId=${workspaceId}`);
      for (const channelId of [secret, used, everyone.id]) {
        expect((await asBot('POST /bot/messages', { channelId, content: 'x' })).status).toBe(403);
        expect((await asBot(`GET /bot/channels/${channelId}/messages`)).status).toBe(403);
      }
      expect(await prisma.message.count({ where: { senderId: bot.botUserId, content: 'x' } })).toBe(0);
    });
  });

  describe('排程', () => {
    const schedule = async (channelIds: string[], content: string) => {
      const sendAt = new Date(Date.now() + 60_000);
      const body = { workspaceId, channelIds, content, sendAt: sendAt.toISOString() };
      const { id } = await chat.ok(u.ann, 'POST /scheduled-messages', body);
      return { id, fire: () => chat.get(ScheduledMessagesScheduler).pollAndFire(sendAt) };
    };

    it('時間到了照一般訊息的格式送到每個頻道', async () => {
      const channelIds = [await makeChannel(), await makeChannel()];
      const { id, fire } = await schedule(channelIds, `@[bob](${u.bob}) 週報`);
      const bob = await chat.connect(u.bob);
      await fire();
      await bob.settle();
      const sent = bob.of('newMessage');
      expect(sent.map((m) => m.channelId).sort()).toEqual([...channelIds].sort());
      const { status, sentBroadcastId } = await prisma.scheduledMessage.findUniqueOrThrow({ where: { id } });
      expect(status).toBe('sent');
      for (const m of sent) {
        expect(m.broadcastId).toBe(sentBroadcastId);
        expect(await chat.ok(u.bob, `GET /messages/${m.id}`)).toEqual(m);
      }
      for (const channelId of channelIds) expect(await inbox(u.bob, channelId)).toHaveLength(1);
    });

    it('作者在送出前被移出其中一個頻道：整批都不送', async () => {
      const [kept, left] = [await makeChannel(), await makeChannel()];
      const { id, fire } = await schedule([kept, left], '不該送出');
      await chat.ok(u.ann, `POST /channels/${left}/leave`);
      await fire();
      expect(await prisma.scheduledMessage.findUnique({ where: { id } })).toMatchObject({ status: 'failed' });
      expect(await prisma.message.count({ where: { channelId: { in: [kept, left] } } })).toBe(0);
    });
  });

  describe('自動化', () => {
    let projectId: string;
    let taskCount = 0;
    beforeAll(async () => {
      projectId = (await prisma.project.create({ data: { workspaceId, name: '自動化' } })).id;
    });
    const rule = (action: string, actionConfig: Record<string, unknown>, as = u.ann) =>
      chat.call(as, 'POST /automation-rules', {
        workspaceId,
        name: `r${++taskCount}`,
        scope: 'project',
        scopeId: projectId,
        trigger: 'task_completed',
        action,
        actionConfig,
      });
    const complete = (title: string) =>
      chat
        .get(AutomationEngine)
        .onTaskCompleted({ id: `t${++taskCount}`, projectId, title, assigneeId: null, dueDate: null });

    it('任務完成時以建立規則的人的身分發到頻道：格式、事件、提及通知都跟一般訊息一樣', async () => {
      const channelId = await makeChannel();
      const created = await rule('post_to_channel', {
        channelId,
        contentTemplate: `@[bob](${u.bob}) 「{{task.title}}」完成了`,
      });
      expect(created.status).toBe(201);
      const bob = await chat.connect(u.bob);
      expect(await complete('報價單')).toBe(1);
      const message = await bob.waitFor('newMessage');
      expect(message).toMatchObject({
        channelId,
        senderId: u.ann,
        type: 'text',
        content: `@[bob](${u.bob}) 「報價單」完成了`,
        parentId: null,
      });
      expect(await chat.ok(u.bob, `GET /messages/${message.id}`)).toEqual(message);
      expect(await inbox(u.bob, channelId)).toMatchObject([{ type: 'mention' }]);
      await prisma.automationRule.update({ where: { id: created.body.id }, data: { enabled: false } });
    });

    it('建立規則的人後來被移出頻道：不再以他的名義發訊息', async () => {
      const channelId = await makeChannel();
      const { body } = await rule('post_to_channel', { channelId, contentTemplate: '不該送出' });
      await chat.ok(u.ann, `POST /channels/${channelId}/leave`);
      const bob = await chat.connect(u.bob);
      expect(await complete('x')).toBe(0);
      await bob.settle();
      expect(bob.of('newMessage')).toEqual([]);
      expect(await prisma.message.count({ where: { channelId, content: '不該送出' } })).toBe(0);
      await prisma.automationRule.update({ where: { id: body.id }, data: { enabled: false } });
    });

    it('規則的對象要在同一個工作空間：別的工作空間的人、頻道都不能指定', async () => {
      const other = await seedWorkspace(prisma, ['stranger']);
      const foreign = await prisma.channel.create({
        data: { workspaceId: other.workspaceId, name: 'foreign', members: { create: [{ userId: u.ann }] } },
      });
      await prisma.workspaceMember.create({ data: { workspaceId: other.workspaceId, userId: u.ann } });
      const nobody = await seedUser(prisma, 'nobody');
      for (const userId of [other.users.stranger, nobody, 'no-such-id']) {
        expect([userId, (await rule('notify_user', { userId })).status]).toEqual([userId, 400]);
      }
      const post = await rule('post_to_channel', { channelId: foreign.id, contentTemplate: 'x' });
      expect(post.status).toBe(400);
      expect(await prisma.automationRule.count({ where: { workspaceId, action: 'notify_user' } })).toBe(0);

      // 同工作空間的人可以；之後他離開工作空間，規則觸發時不再通知他
      const ok = await rule('notify_user', { userId: u.bob, title: '完成通知' });
      expect(ok.status).toBe(201);
      expect(await complete('第一次')).toBe(1);
      const notified = () => prisma.notification.count({ where: { userId: u.bob, type: 'automation' } });
      expect(await notified()).toBe(1);
      const membership = { workspaceId_userId: { workspaceId, userId: u.bob } };
      const member = await prisma.workspaceMember.delete({ where: membership });
      try {
        expect(await complete('第二次')).toBe(0);
        expect(await notified()).toBe(1);
      } finally {
        await prisma.workspaceMember.create({ data: member });
      }
      // 舊資料裡指到別的工作空間的人的規則（建立時還沒有檢查）：觸發時擋下
      await prisma.automationRule.update({
        where: { id: ok.body.id },
        data: { actionConfig: { userId: other.users.stranger } },
      });
      expect(await complete('第三次')).toBe(0);
      expect(await prisma.notification.count({ where: { userId: other.users.stranger } })).toBe(0);
      await prisma.automationRule.update({ where: { id: ok.body.id }, data: { enabled: false } });
    });
  });

  describe('AI', () => {
    /** 等 AI 的回覆出現在這條連線上。 */
    const replyOn = (socket: { waitFor: (event: string, matches: (m: any) => boolean) => Promise<any> }) =>
      socket.waitFor('newMessage', (m) => m.sender.username === 'ai');

    it('@ai 會在頻道裡回覆：格式相同、算未讀；同一則重送不會再問一次', async () => {
      const channelId = await makeChannel();
      const bob = await chat.connect(u.bob);
      const body = { channelId, content: '@ai 你好', clientId: randomUUID() };
      await Promise.all([1, 2, 3].map(() => chat.ok(u.ann, 'POST /messages', body)));
      const reply = await replyOn(bob);
      expect(reply).toMatchObject({ content: 'AI 的回答', type: 'text', channelId });
      expect(await chat.ok(u.bob, `GET /messages/${reply.id}`)).toEqual(reply);
      expect(prompts).toHaveLength(1);
      const listed = (await chat.ok(u.bob, `GET /channels?workspaceId=${workspaceId}`)).find(
        (c: any) => c.id === channelId,
      );
      expect(listed).toMatchObject({ unreadCount: 2, memberCount: 2 });
    });

    it('回答裡的提及不會通知任何人；太長就截短', async () => {
      const channelId = await makeChannel();
      const bob = await chat.connect(u.bob);
      answer = `@[bob](${u.bob}) @[所有人](all) ${'長'.repeat(12_000)}`;
      await chat.send(u.ann, channelId, '@ai 請廣播');
      expect((await replyOn(bob)).content).toHaveLength(10_000);
      expect(await inbox(u.bob, channelId)).toEqual([]);
      expect(await inbox(u.ann, channelId)).toEqual([]);
    });

    it('在討論串裡 @ai：回在同一個討論串裡，問模型的內容是這個討論串，不是頻道的主訊息', async () => {
      const channelId = await makeChannel();
      const root = await chat.send(u.ann, channelId, '第三季的報價討論');
      await chat.send(u.bob, channelId, '討論串裡的第一則回覆', { parentId: root.id });
      await chat.send(u.ann, channelId, '頻道裡不相干的主訊息');
      const bob = await chat.connect(u.bob);
      const question = await chat.send(u.ann, channelId, '@ai 幫我整理這個討論串', { parentId: root.id });
      const reply = await replyOn(bob);
      expect(reply).toMatchObject({ content: 'AI 的回答', channelId, parentId: root.id, parentReplyCount: 3 });
      const thread = await chat.ok(u.bob, `GET /messages/thread/${root.id}`);
      expect(thread.map((m: any) => m.id)).toEqual([expect.any(String), question.id, reply.id]);
      const { parentReplyCount: _count, ...dto } = reply;
      expect(thread[2]).toEqual(dto);

      expect(prompts).toHaveLength(1);
      const asked = prompts[0].messages.filter((m: any) => m.role === 'user').map((m: any) => m.content);
      expect(asked).toEqual([
        'ann: 第三季的報價討論',
        'bob: 討論串裡的第一則回覆',
        'ann: @ai 幫我整理這個討論串',
      ]);
    });

    it('模型服務壞掉：訊息照樣送出，AI 回一句失敗說明', async () => {
      const channelId = await makeChannel();
      const bob = await chat.connect(u.bob);
      answer = null;
      const message = await chat.send(u.ann, channelId, '@ai 在嗎');
      expect((await replyOn(bob)).content).toContain('回覆失敗');
      expect(bob.of('newMessage')[0]).toEqual(message);
    });
  });
});
