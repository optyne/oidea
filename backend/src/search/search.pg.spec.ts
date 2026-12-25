import { randomUUID } from 'crypto';
import { AuditModule } from '../audit/audit.module';
import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { FilesApp, startFilesApp } from '../files/testing/files-app';
import { SearchModule } from './search.module';

/** 真的 Postgres、真的 HTTP。檔案的權限矩陣在 files.pg.spec.ts，這裡只驗搜尋有接上同一套。 */
describePg('全域搜尋', (prisma) => {
  let app: FilesApp;
  let ws: string;
  let u: Record<'boss' | 'amy' | 'bob' | 'carl' | 'leaver' | 'outsider', string>;
  const channels = {} as Record<'pub' | 'priv' | 'dm' | 'trio' | 'gone', string>;
  const messages = {} as Record<string, string>;
  const tag = randomUUID().slice(0, 8);

  const search = async (as: string, query: Record<string, string>) => {
    const res = await app.call(as, 'GET', `/search?${new URLSearchParams({ workspaceId: ws, limit: '20', ...query })}`);
    expect([res.status, res.body]).toEqual([200, expect.anything()]);
    return res.body;
  };
  /** 搜得到哪幾則訊息（用測試裡取的名字）。 */
  const namesFor = async (as: string, q: string) => {
    const ids = (await search(as, { q })).messages.map((m: any) => m.id);
    return Object.keys(messages).filter((name) => ids.includes(messages[name])).sort();
  };

  beforeAll(async () => {
    app = await startFilesApp(prisma, [AuditModule, SearchModule]);
    const seeded = await seedWorkspace(prisma, ['boss', 'amy', 'bob', 'carl', 'leaver']);
    ws = seeded.workspaceId;
    u = { ...seeded.users, outsider: await seedUser(prisma, 'outsider') };
    const make = async (key: keyof typeof channels, type: string, members: string[], deletedAt?: Date) => {
      const row = await prisma.channel.create({
        data: {
          workspaceId: ws,
          // 私訊的 name 是內部代號，不可以出現在結果裡
          name: type === 'dm' ? `dm:${key}` : key,
          type,
          deletedAt,
          members: {
            create: members.map((userId, i) => ({ userId, joinedAt: new Date(Date.UTC(2026, 0, 1, 0, i)) })),
          },
        },
      });
      channels[key] = row.id;
    };
    await make('pub', 'public', [u.amy, u.bob]);
    await make('priv', 'private', [u.amy, u.bob, u.leaver]);
    await make('dm', 'dm', [u.amy, u.bob]);
    await make('trio', 'dm', [u.amy, u.bob, u.carl]);
    await make('gone', 'public', [u.amy, u.bob], new Date());
    const say = async (name: string, channel: keyof typeof channels, data: { deletedAt?: Date; parentId?: string } = {}) => {
      const row = await prisma.message.create({
        data: { channelId: channels[channel], senderId: u.bob, content: `${tag} ${name} 開會`, ...data },
      });
      messages[name] = row.id;
    };
    await say('pub', 'pub');
    await say('priv', 'priv');
    await say('dm', 'dm');
    await say('trio', 'trio');
    await say('gone', 'gone');
    await say('deleted', 'pub', { deletedAt: new Date() });
    await say('reply', 'priv', { parentId: messages.priv });
    await say('replyToDeleted', 'pub', { parentId: messages.deleted });
    await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: ws, userId: u.leaver } } });
  });
  afterAll(() => app.close());

  it.each([
    ['amy', ['dm', 'priv', 'pub', 'reply', 'replyToDeleted', 'trio']],
    ['bob', ['dm', 'priv', 'pub', 'reply', 'replyToDeleted', 'trio']],
    ['carl', ['pub', 'replyToDeleted', 'trio']],
    ['boss', ['pub', 'replyToDeleted']],
  ] as const)('%s 只搜得到自己看得到的頻道裡的訊息', async (who, expected) => {
    expect(await namesFor(u[who], tag)).toEqual(expected);
  });

  it.each(['leaver', 'outsider'] as const)('%s 不是工作空間成員 → 403，只搜其中一類也一樣', async (who) => {
    for (const types of ['', 'messages', 'tasks', 'pages', 'files']) {
      const { status } = await app.call(u[who], 'GET', `/search?workspaceId=${ws}&q=${tag}&types=${types}`);
      expect([types, status]).toEqual([types, 403]);
    }
  });

  it('別的工作空間的訊息不會混進來，兩邊都是成員也一樣', async () => {
    const other = await seedWorkspace(prisma, ['stranger']);
    await prisma.workspaceMember.create({ data: { workspaceId: other.workspaceId, userId: u.boss } });
    const channel = await prisma.channel.create({ data: { workspaceId: other.workspaceId, name: 'general' } });
    const row = await prisma.message.create({
      data: { channelId: channel.id, senderId: other.users.stranger, content: `${tag} 別家公司` },
    });
    expect((await search(u.boss, { q: tag })).messages.map((m: any) => m.id)).not.toContain(row.id);
  });

  it('帶 parentId、channelType；私訊的頻道名稱是對方的名字，沒有多出來的欄位', async () => {
    const byName = async (as: string) => {
      const found = (await search(as, { q: tag })).messages;
      return Object.fromEntries(
        Object.entries(messages)
          .map(([name, id]) => [name, found.find((m: any) => m.id === id)])
          .filter(([, message]) => message),
      );
    };
    const amy = await byName(u.amy);
    const label = (m: any) => [m.channelName, m.channelType, m.parentId];
    expect(label(amy.pub)).toEqual(['pub', 'public', null]);
    expect(label(amy.reply)).toEqual(['priv', 'private', messages.priv]);
    expect(label(amy.replyToDeleted)).toEqual(['pub', 'public', messages.deleted]);
    expect(label(amy.dm)).toEqual(['bob', 'dm', null]);
    expect(label(amy.trio)).toEqual(['bob、carl', 'dm', null]);
    expect(label((await byName(u.bob)).dm)).toEqual(['amy', 'dm', null]);
    expect(Object.keys(amy.dm).sort()).toEqual([
      'channelId',
      'channelName',
      'channelType',
      'createdAt',
      'id',
      'parentId',
      'senderAvatar',
      'senderName',
      'snippet',
    ]);
    expect(amy.pub.snippet).toBe(`«${tag}» pub 開會`);
  });

  it('% 與 _ 就是這兩個字；反斜線、引號、NUL 不會弄壞查詢', async () => {
    const contents: Record<string, string> = {
      percent: `${tag}w 100% 完成`,
      percentDecoy: `${tag}w 100x 完成`,
      underscore: `${tag}w a_b`,
      underscoreDecoy: `${tag}w axb`,
      backslash: `${tag}w C:\\temp`,
      quote: `${tag}w it's`,
    };
    for (const [name, content] of Object.entries(contents)) {
      const row = await prisma.message.create({ data: { channelId: channels.pub, senderId: u.bob, content } });
      messages[name] = row.id;
    }
    expect(await namesFor(u.amy, '100%')).toEqual(['percent']);
    expect(await namesFor(u.amy, '%')).toEqual(['percent']);
    expect(await namesFor(u.amy, 'a_b')).toEqual(['underscore']);
    expect(await namesFor(u.amy, '_')).toEqual(['underscore']);
    expect(await namesFor(u.amy, 'c:\\temp')).toEqual(['backslash']);
    expect(await namesFor(u.amy, '\\')).toEqual(['backslash']);
    expect(await namesFor(u.amy, `it's`)).toEqual(['quote']);
    expect(await namesFor(u.amy, '100\u0000%')).toEqual(['percent']);
    // 只有 NUL、只有空白：等於沒有輸入，不可以變成「全部符合」
    for (const q of ['\u0000', '  ']) expect((await search(u.amy, { q })).messages).toEqual([]);
  });

  it('任務的標題與說明也不把 % 當萬用字元', async () => {
    const project = await prisma.project.create({
      data: { workspaceId: ws, name: 'p', columns: { create: { name: 'todo', position: 0 } } },
      include: { columns: true },
    });
    const create = (title: string, description?: string) =>
      prisma.task.create({ data: { projectId: project.id, columnId: project.columns[0].id, title, description } });
    await create(`${tag}t 50% 折扣`);
    await create(`${tag}t 50x 折扣`);
    await create('別的標題', `${tag}t 50% 說明`);
    const { tasks } = await search(u.carl, { q: `${tag}t 50%` });
    expect(tasks.map((t: any) => t.title).sort()).toEqual([`${tag}t 50% 折扣`, '別的標題'].sort());
  });

  it('檔案用同一套權限，回傳 FileDto', async () => {
    const upload = async (channelId?: string) =>
      (await app.upload(u.amy, { workspaceId: ws, ...(channelId ? { channelId } : {}) }, { name: `${tag}.txt` })).body;
    const library = await upload();
    const secret = await upload(channels.priv);
    const ids = async (as: string) => (await search(as, { q: tag, types: 'files' })).files.map((f: any) => f.id).sort();
    expect(await ids(u.amy)).toEqual([library.id, secret.id].sort());
    expect(await ids(u.boss)).toEqual([library.id]);
    expect((await search(u.boss, { q: tag })).files[0]).toEqual(library);
  });

  it('筆記頁：沒有權限的頁面連標題都不出現；被擋掉的頁面不會佔掉名額', async () => {
    const page = (title: string, data: { visibility?: string; deletedAt?: Date } = {}) =>
      prisma.knowledgePage.create({ data: { workspaceId: ws, createdById: u.amy, title: `${tag} ${title}`, ...data } });
    await page('公開');
    await page('已刪除', { deletedAt: new Date() });
    await page('私人一', { visibility: 'private' });
    await page('私人二', { visibility: 'private' });
    const titles = async (as: string, limit = '20') =>
      (await search(as, { q: tag, types: 'pages', limit })).pages.map((p: any) => p.title.slice(tag.length + 1)).sort();
    expect(await titles(u.amy)).toEqual(['公開', '私人一', '私人二'].sort());
    expect(await titles(u.bob)).toEqual(['公開']);
    expect(await titles(u.bob, '1')).toEqual(['公開']);
    expect(await titles(u.amy, '1')).toHaveLength(1);
  });

  it('沒帶 workspaceId（或帶成陣列）：400，不是 500', async () => {
    for (const query of [`q=${tag}`, `workspaceId=&q=${tag}`, `workspaceId[]=${ws}&q=${tag}`]) {
      const res = await app.call(u.amy, 'GET', `/search?${query}`);
      expect([query, res.status, res.body.message]).toEqual([query, 400, '請指定 workspaceId']);
    }
  });

  it('limit 亂寫時用預設值，不會變成 500', async () => {
    for (const limit of ['abc', '', '-3', '0', '99999']) {
      expect((await app.call(u.amy, 'GET', `/search?workspaceId=${ws}&q=${tag}&limit=${limit}`)).status).toBe(200);
    }
  });
});
