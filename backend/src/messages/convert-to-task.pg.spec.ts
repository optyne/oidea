import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';

/** C-18 把訊息轉成任務。 */
describePg('訊息轉任務 (C-18，真的 HTTP 與 Postgres)', (prisma) => {
  const chat = new ChatHarness(prisma);
  let workspaceId: string;
  let u: Record<'ann' | 'bob' | 'cat', string>;
  let channelId: string;
  let target: { projectId: string; columnId: string };

  const makeProject = async (inWorkspace: string) => {
    const project = await prisma.project.create({
      data: { workspaceId: inWorkspace, name: 'p', columns: { create: { name: 'todo', position: 0 } } },
      include: { columns: true },
    });
    return { projectId: project.id, columnId: project.columns[0].id };
  };

  beforeAll(async () => {
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['ann', 'bob', 'cat']));
    const body = { workspaceId, name: 'team', type: 'private', memberIds: [u.bob] };
    channelId = (await chat.ok(u.ann, 'POST /channels', body)).id;
    target = await makeProject(workspaceId);
  });
  afterAll(() => chat.stop());

  const convert = (messageId: string, body: object = {}, userId = u.bob) =>
    chat.call(userId, `POST /messages/${messageId}/convert-to-task`, { ...target, ...body });

  it('TC-C18-001/002: 記住來源訊息，預設標題是內容前 100 字、說明是完整內容、優先度 medium', async () => {
    const content = '長'.repeat(150);
    const message = await chat.send(u.ann, channelId, content);
    expect(await convert(message.id)).toMatchObject({
      status: 201,
      body: {
        ...target,
        sourceMessageId: message.id,
        title: '長'.repeat(100),
        description: content,
        priority: 'medium',
      },
    });
  });

  it('TC-C18-003: 沒有文字的訊息，標題是「（空訊息）」、沒有說明', async () => {
    const data = { workspaceId, uploaderId: u.ann, fileName: 'a', fileType: 'x', fileSize: 1, url: 'x' };
    const { id: fileId } = await prisma.file.create({ data });
    const message = await chat.ok(u.ann, 'POST /messages', { channelId, fileIds: [fileId] });
    expect((await convert(message.id)).body).toMatchObject({ title: '（空訊息）', description: null });
  });

  it('TC-C18-004: 可以指定標題、說明、優先度、期限與負責人', async () => {
    const message = await chat.send(u.ann, channelId, 'hi');
    const wanted = {
      title: '標題',
      description: '說明',
      priority: 'high',
      dueDate: '2026-12-31T00:00:00.000Z',
      assigneeId: u.cat,
    };
    expect((await convert(message.id, wanted)).body).toMatchObject(wanted);
  });

  it('TC-C18-005～009: 訊息不存在或已刪除 404、非頻道成員 403、專案／欄位／負責人不對 400', async () => {
    const message = await chat.send(u.ann, channelId, 'hi');
    const deleted = await chat.send(u.ann, channelId, 'bye');
    await chat.ok(u.ann, `DELETE /messages/${deleted.id}`);
    const foreign = await makeProject((await seedWorkspace(prisma, ['x'])).workspaceId);
    const another = await makeProject(workspaceId);
    const outsider = await seedUser(prisma, 'outsider');
    const before = await prisma.task.count({ where: { sourceMessageId: { in: [message.id, deleted.id] } } });

    expect((await convert('no-such-message')).status).toBe(404);
    expect((await convert(deleted.id)).status).toBe(404);
    expect((await convert(message.id, {}, u.cat)).status).toBe(403);
    expect((await convert(message.id, foreign)).status).toBe(400);
    expect((await convert(message.id, { columnId: another.columnId })).status).toBe(400);
    expect((await convert(message.id, { assigneeId: outsider })).status).toBe(400);
    expect(await prisma.task.count({ where: { sourceMessageId: { in: [message.id, deleted.id] } } })).toBe(before);
  });
});
