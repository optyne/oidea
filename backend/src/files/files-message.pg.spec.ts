import { randomUUID } from 'crypto';
import { describePg, seedWorkspace } from '../common/testing/pg';
import { ChatHarness } from '../realtime/testing/chat-harness';
import { FilesModule } from './files.module';

/** 從檔案庫刪掉訊息上的附件：訊息要跟著更新，而且不能留下空白訊息。 */
describePg('刪除訊息上的附件（真的 HTTP、socket 與 Postgres）', (prisma) => {
  const chat = new ChatHarness(prisma, [FilesModule]);
  let workspaceId: string;
  let u: Record<'owner' | 'ann' | 'bob', string>;
  let channelId: string;

  beforeAll(async () => {
    await chat.start();
    ({ workspaceId, users: u } = await seedWorkspace(prisma, ['owner', 'ann', 'bob']));
    channelId = (await chat.ok(u.ann, 'POST /channels', { workspaceId, name: 'f1', type: 'private', memberIds: [u.bob] })).id;
  });
  afterAll(() => chat.stop());
  afterEach(() => chat.disconnectAll());

  const makeFile = (fileName: string) =>
    prisma.file.create({
      data: {
        workspaceId,
        uploaderId: u.ann,
        fileName,
        fileType: 'text/plain',
        fileSize: 1,
        url: '',
        objectKey: randomUUID(),
      },
    });

  it('訊息還有別的內容：附件刪掉，頻道裡的人收到 messageUpdated，內容跟 REST 相同', async () => {
    const [first, second] = [await makeFile('a.txt'), await makeFile('b.txt')];
    const message = await chat.send(u.ann, channelId, '兩個附件', { fileIds: [first.id, second.id] });
    const bob = await chat.connect(u.bob);

    await chat.ok(u.ann, `DELETE /files/${first.id}`);
    const updated = await bob.waitFor('messageUpdated');
    expect(updated).toMatchObject({ id: message.id, content: '兩個附件', editedAt: null, files: [{ id: second.id }] });
    expect(updated.files).toHaveLength(1);
    expect(await chat.ok(u.bob, `GET /messages/${message.id}`)).toEqual(updated);
    expect(chat.removedObjects).toContain(first.objectKey);

    // 有文字的訊息，最後一個附件也可以刪
    await chat.ok(u.ann, `DELETE /files/${second.id}`);
    expect(await bob.waitFor('messageUpdated', (m: any) => m.files.length === 0)).toMatchObject({
      id: message.id,
      content: '兩個附件',
    });
  });

  it('訊息只有這一個附件、沒有文字：400 file_in_use，檔案與訊息原封不動，也沒有事件', async () => {
    const file = await makeFile('only.txt');
    const message = await chat.ok(u.ann, 'POST /messages', { channelId, type: 'file', fileIds: [file.id] });
    const bob = await chat.connect(u.bob);

    const res = await chat.call(u.ann, `DELETE /files/${file.id}`);
    expect([res.status, res.body.code]).toEqual([400, 'file_in_use']);
    expect((await prisma.file.findUniqueOrThrow({ where: { id: file.id } })).deletedAt).toBeNull();
    expect(chat.removedObjects).not.toContain(file.objectKey);
    expect(await chat.ok(u.bob, `GET /messages/${message.id}`)).toEqual(message);
    await bob.settle();
    expect(bob.of('messageUpdated')).toEqual([]);

    // 要刪就刪整則訊息，附件跟著刪
    await chat.ok(u.ann, `DELETE /messages/${message.id}`);
    expect((await prisma.file.findUniqueOrThrow({ where: { id: file.id } })).deletedAt).not.toBeNull();
    expect((await chat.call(u.ann, `DELETE /files/${file.id}`)).status).toBe(404);
  });

  it('沒附在訊息上的檔案照舊刪除，不送訊息事件', async () => {
    const file = await makeFile('library.txt');
    const bob = await chat.connect(u.bob);
    await chat.ok(u.ann, `DELETE /files/${file.id}`);
    await bob.settle();
    expect(bob.of('messageUpdated')).toEqual([]);
    expect(chat.removedObjects).toContain(file.objectKey);
  });
});
