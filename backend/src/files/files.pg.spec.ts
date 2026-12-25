import { randomBytes, randomUUID } from 'crypto';
import { AuditModule } from '../audit/audit.module';
import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { SearchModule } from '../search/search.module';
import { FilesModule } from './files.module';
import { FilesService } from './files.service';
import { UnsentUploadsSweeper } from './unsent-uploads.sweeper';
import { fileNameOf, FilesApp, startFilesApp, TEST_MAX_BYTES } from './testing/files-app';

const DTO_KEYS = [
  'channelId',
  'createdAt',
  'fileName',
  'fileSize',
  'fileType',
  'folderPath',
  'id',
  'messageId',
  'taskId',
  'uploaderId',
  'url',
  'workspaceId',
];

/** 真的 Postgres、真的 HTTP；只有物件儲存是記憶體版。 */
describePg('檔案', (prisma) => {
  let app: FilesApp;
  let ws: string;
  let u: Record<'boss' | 'admin' | 'hr' | 'amy' | 'bob' | 'carl' | 'leaver' | 'outsider', string>;
  const channels = {} as Record<'pub' | 'priv' | 'dm' | 'gone', string>;
  /** 這一輪測試專用的字，搜尋時不會撞到別人的資料。 */
  const tag = randomUUID().slice(0, 8);

  /** 上傳一個檔案，預期成功，回傳 FileDto。 */
  const add = async (as: string, query: Record<string, string> = {}, file: Parameters<FilesApp['upload']>[2] = {}) => {
    const res = await app.upload(as, { workspaceId: ws, ...query }, { name: 'a.bin', ...file });
    expect([res.status, res.body]).toEqual([201, expect.anything()]);
    return res.body;
  };
  const rowOf = (id: string) => prisma.file.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    app = await startFilesApp(prisma, [AuditModule, FilesModule, SearchModule]);
    const seeded = await seedWorkspace(prisma, ['boss', 'admin', 'hr', 'amy', 'bob', 'carl', 'leaver']);
    ws = seeded.workspaceId;
    u = { ...seeded.users, outsider: await seedUser(prisma, 'outsider') };
    for (const role of ['admin', 'hr'] as const) {
      await prisma.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId: ws, userId: u[role] } },
        data: { role },
      });
    }
    const make = async (key: keyof typeof channels, type: string, members: string[]) => {
      const row = await prisma.channel.create({
        data: { workspaceId: ws, name: key, type, members: { create: members.map((userId) => ({ userId })) } },
      });
      channels[key] = row.id;
    };
    await make('pub', 'public', [u.amy, u.bob]);
    await make('priv', 'private', [u.amy, u.bob, u.leaver]);
    await make('dm', 'dm', [u.amy, u.bob]);
    await make('gone', 'public', [u.amy, u.bob]);
  });
  afterAll(() => app.close());

  describe('誰看得到', () => {
    /** 名字 → 檔案 id。每個檔案放在跟自己同名的資料夾，這樣從資料夾列表也看得出漏了誰。 */
    const files = {} as Record<'library' | 'pub' | 'priv' | 'dm' | 'leavers' | 'gone' | 'internal' | 'deleted', string>;
    const EVERYONE = ['library', 'pub'];
    const CHANNEL_MEMBERS = ['dm', 'leavers', 'library', 'priv', 'pub'];

    beforeAll(async () => {
      const put = async (key: keyof typeof files, as: string, channelId?: string) => {
        const target = { folderPath: `${tag}-${key}`, ...(channelId ? { channelId } : {}) };
        files[key] = (await add(as, target, { name: `${tag} ${key}.txt` })).id;
      };
      await put('library', u.amy);
      await put('pub', u.amy, channels.pub);
      await put('priv', u.amy, channels.priv);
      await put('dm', u.amy, channels.dm);
      await put('leavers', u.leaver, channels.priv);
      await put('gone', u.amy, channels.gone);
      await prisma.channel.update({ where: { id: channels.gone }, data: { deletedAt: new Date() } });
      await put('deleted', u.amy);
      expect((await app.call(u.amy, 'DELETE', `/files/${files.deleted}`)).status).toBe(200);
      // 以前白板的縮圖是一筆 internal 的檔案；現在不再產生，但舊資料還在
      files.internal = (await add(u.amy, { folderPath: `${tag}-internal` }, { name: `${tag} internal.png` })).id;
      await prisma.file.update({ where: { id: files.internal }, data: { internal: true } });
      // 離職：頻道成員的列還在，但已經不是工作空間成員
      await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: ws, userId: u.leaver } } });
    });

    const namesOf = (ids: string[]) =>
      Object.entries(files)
        .filter(([, id]) => ids.includes(id))
        .map(([name]) => name)
        .sort();
    const allowed = async (request: (id: string) => Promise<{ status: number }>) => {
      const ok: string[] = [];
      for (const [name, id] of Object.entries(files)) {
        const { status } = await request(id);
        if (status === 200) ok.push(name);
        else expect([name, status]).toEqual([name, 404]);
      }
      return ok.sort();
    };
    /** 每一條拿得到檔案的路，各自回報這個人拿得到哪幾個。 */
    const WAYS: Record<string, (as: string) => Promise<string[]>> = {
      列表: async (as) => namesOf((await app.call(as, 'GET', `/files/workspace/${ws}`)).body.map((f: any) => f.id)),
      檔案庫: async (as) => {
        const { items, total } = (await app.call(as, 'GET', `/files/workspace/${ws}/browse?search=${tag}`)).body;
        expect(total).toBe(items.length);
        return namesOf(items.map((f: any) => f.id));
      },
      資料夾: async (as) =>
        (await app.call(as, 'GET', `/files/workspace/${ws}/folders`)).body
          .filter((folder: string) => folder.startsWith(tag))
          .map((folder: string) => folder.slice(tag.length + 1)),
      搜尋: async (as) =>
        namesOf((await app.call(as, 'GET', `/search?workspaceId=${ws}&q=${tag}&limit=20`)).body.files.map((f: any) => f.id)),
      單筆: (as) => allowed((id) => app.call(as, 'GET', `/files/${id}`)),
      移動: (as) =>
        allowed(async (id) =>
          app.call(as, 'PATCH', `/files/${id}/folder`, {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ folderPath: (await rowOf(id)).folderPath }),
          }),
        ),
    };

    it.each([
      ['amy（上傳的人，頻道成員）', 'amy', CHANNEL_MEMBERS],
      ['bob（頻道成員）', 'bob', CHANNEL_MEMBERS],
      ['carl（同公司，不在頻道裡）', 'carl', EVERYONE],
      ['boss（工作空間 owner，不在頻道裡）', 'boss', EVERYONE],
      ['admin（工作空間管理員，不在頻道裡）', 'admin', EVERYONE],
    ] as const)('%s', async (_label, who, expected) => {
      for (const [way, list] of Object.entries(WAYS)) {
        expect([way, await list(u[who])]).toEqual([way, expected]);
      }
    });

    it('看不到的檔案也刪不掉：管理員刪私人頻道與私訊的附件是 404，檔案原封不動', async () => {
      for (const who of ['carl', 'boss', 'admin'] as const) {
        for (const name of ['priv', 'dm', 'leavers', 'gone', 'internal'] as const) {
          const res = await app.call(u[who], 'DELETE', `/files/${files[name]}`);
          expect([who, name, res.status]).toEqual([who, name, 404]);
          const row = await rowOf(files[name]);
          expect(row.deletedAt).toBeNull();
          expect(app.storage.objects.has(row.objectKey!)).toBe(true);
        }
      }
    });

    it.each(['leaver', 'outsider'] as const)('%s 不是工作空間成員：全部 403，連自己以前上傳的也一樣', async (who) => {
      const own = files.leavers;
      const requests: Array<[string, string]> = [
        ['GET', `/files/workspace/${ws}`],
        ['GET', `/files/workspace/${ws}/browse`],
        ['GET', `/files/workspace/${ws}/folders`],
        ['GET', `/search?workspaceId=${ws}&q=${tag}`],
        ['GET', `/files/${files.library}`],
        ['GET', `/files/${own}`],
        ['PATCH', `/files/${own}/folder`],
        ['DELETE', `/files/${own}`],
      ];
      for (const [method, path] of requests) {
        const res = await app.call(u[who], method, path);
        expect([method, path, res.status]).toEqual([method, path, 403]);
      }
      expect((await app.upload(u[who], { workspaceId: ws }, { name: 'a.txt' })).status).toBe(403);
      expect((await app.upload(u[who], { workspaceId: ws, channelId: channels.priv }, { name: 'a.txt' })).status).toBe(403);
      expect((await rowOf(own)).deletedAt).toBeNull();
    });

    it('別的工作空間的檔案不會混進來，兩邊都是成員也一樣；不是那邊的成員，知道 id 也拿不到', async () => {
      const other = (await seedWorkspace(prisma, ['stranger'])).workspaceId;
      await prisma.workspaceMember.create({ data: { workspaceId: other, userId: u.amy } });
      const target = { workspaceId: other, folderPath: `${tag}-other` };
      const foreign = await add(u.amy, target, { name: `${tag} other.txt` });
      for (const path of [
        `/files/workspace/${ws}`,
        `/files/workspace/${ws}/browse?search=${tag}`,
        `/files/workspace/${ws}/folders`,
        `/search?workspaceId=${ws}&q=${tag}&limit=20`,
      ]) {
        const { status, bytes } = await app.call(u.amy, 'GET', path);
        const folders = ['library', 'other'].map((name) => bytes.toString().includes(`${tag}-${name}`));
        expect([path, status, folders]).toEqual([path, 200, [true, false]]);
      }
      expect((await app.call(u.amy, 'GET', `/files/${foreign.id}`)).status).toBe(200);
      expect((await app.call(u.carl, 'GET', `/files/${foreign.id}`)).status).toBe(403);
    });

    it('除了看簽章的內容接口，沒登入一律 401', async () => {
      for (const [method, path] of [
        ['GET', `/files/${files.library}`],
        ['DELETE', `/files/${files.library}`],
        ['PATCH', `/files/${files.library}/folder`],
        ['GET', `/files/workspace/${ws}`],
        ['GET', `/files/workspace/${ws}/browse`],
        ['GET', `/files/workspace/${ws}/folders`],
        ['GET', `/search?workspaceId=${ws}&q=${tag}`],
      ]) {
        expect([path, (await app.call(null, method, path)).status]).toEqual([path, 401]);
      }
      expect((await app.upload(null, { workspaceId: ws }, { name: 'a.txt' })).status).toBe(401);
    });

    it('別的功能引用檔案（資料庫的檔案欄位）也是同一條規則：看不到的檔案不能引用，也問不出它存不存在', async () => {
      const service = app.app.get(FilesService);
      const check = (who: keyof typeof u, names: Array<keyof typeof files>) =>
        service.assertVisible(u[who], ws, names.map((name) => files[name])).then(
          () => 'ok',
          (err) => err.getStatus(),
        );
      expect(await check('carl', ['library', 'pub', 'library'])).toBe('ok');
      expect(await check('amy', ['library', 'pub', 'priv', 'dm', 'leavers'])).toBe('ok');
      for (const name of ['priv', 'dm', 'leavers', 'gone', 'internal', 'deleted'] as const) {
        expect([name, await check('carl', ['library', name])]).toEqual([name, 400]);
      }
      expect(await check('amy', ['gone'])).toBe(400);
      expect(await service.assertVisible(u.carl, ws, [randomUUID()]).catch((err) => err.getStatus())).toBe(400);
      expect(await service.assertVisible(u.carl, ws, [])).toBeUndefined();
      expect(await check('outsider', ['library'])).toBe(403);
    });

    it('不存在的檔案 404', async () => {
      for (const method of ['GET', 'DELETE']) {
        expect((await app.call(u.amy, method, `/files/${randomUUID()}`)).status).toBe(404);
      }
    });
  });

  describe('上傳', () => {
    it.each([
      '報價單 2026-12（最終版）.png',
      '生日🎂蛋糕👩‍👩‍👧.png',
      // 看起來像亂碼，其實就是這個名字：不可以再轉一次
      'Ã©Ã¨.png',
      "it's 100% (1) + a&b=c.png",
    ])('檔名 %s：上傳再下載，檔名與每個位元組都相同', async (name) => {
      const body = randomBytes(900);
      const file = await add(u.amy, { channelId: channels.pub }, { name, type: 'image/png', body });
      expect(file.fileName).toBe(name);
      expect((await app.call(u.bob, 'GET', `/files/${file.id}`)).body.fileName).toBe(name);
      const res = await app.call(null, 'GET', file.url);
      expect(res.status).toBe(200);
      expect(res.bytes.equals(body)).toBe(true);
      expect(fileNameOf(res.headers)).toBe(name);
    });

    it('用 filename*= 標明編碼的檔名也對；夾帶換行與 NUL 不會弄壞資料庫或標頭', async () => {
      const plain = await add(u.amy, {}, { disposition: `filename*=UTF-8''%E5%A0%B1%E5%83%B9.txt` });
      expect(plain.fileName).toBe('報價.txt');
      const evil = await add(u.amy, {}, { disposition: `filename*=UTF-8''a%0D%0AX-Evil%3A%201%0D%0A%0D%0A%22%3B%00.txt` });
      expect(evil.fileName).toBe('aX-Evil: 1";.txt');
      const res = await app.call(null, 'GET', evil.url);
      expect([res.status, res.headers.get('x-evil'), fileNameOf(res.headers)]).toEqual([200, null, evil.fileName]);
    });

    it('內容型別亂寫或沒寫：收得下來，但一律當下載', async () => {
      for (const type of ['text/html', 'image/svg+xml', 'garbage', null]) {
        const file = await add(u.amy, {}, { name: 'photo.png', type, body: '<script>alert(1)</script>' });
        const res = await app.call(null, 'GET', file.url);
        expect(res.headers.get('content-type')).toBe('application/octet-stream');
        expect(res.headers.get('content-disposition')).toMatch(/^attachment;/);
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      }
    });

    it('物件路徑是 <workspaceId>/<檔案 id>，不含檔名', async () => {
      const file = await add(u.amy, {}, { name: '薪資.xlsx' });
      expect((await rowOf(file.id)).objectKey).toBe(`${ws}/${file.id}`);
      expect(app.storage.objects.has(`${ws}/${file.id}`)).toBe(true);
    });

    it('剛好等於上限可以；多一個位元組就 413 file_too_large，什麼都沒存', async () => {
      const exact = await add(u.amy, {}, { body: Buffer.alloc(TEST_MAX_BYTES, 1) });
      expect(exact.fileSize).toBe(TEST_MAX_BYTES);
      expect((await app.call(null, 'GET', exact.url)).bytes.length).toBe(TEST_MAX_BYTES);

      const objects = app.storage.objects.size;
      const rows = await prisma.file.count({ where: { workspaceId: ws } });
      for (const size of [TEST_MAX_BYTES + 1, 5 * 1024 * 1024]) {
        const res = await app.upload(u.amy, { workspaceId: ws }, { name: 'big.bin', body: Buffer.alloc(size) });
        expect([size, res.status, res.body?.code]).toEqual([size, 413, 'file_too_large']);
        expect(res.body.message).toContain('0.001 MB');
      }
      expect(app.storage.objects.size).toBe(objects);
      expect(await prisma.file.count({ where: { workspaceId: ws } })).toBe(rows);
    });

    it('頻道、任務、工作空間對不上就拒絕，而且什麼都沒存', async () => {
      const other = await seedWorkspace(prisma, ['stranger']);
      const foreign = await prisma.channel.create({
        data: {
          workspaceId: other.workspaceId,
          name: 'foreign',
          members: { create: [{ userId: u.amy }] },
        },
      });
      await prisma.workspaceMember.create({ data: { workspaceId: other.workspaceId, userId: u.amy } });
      const project = await prisma.project.create({
        data: { workspaceId: other.workspaceId, name: 'p', columns: { create: { name: 'todo', position: 0 } } },
        include: { columns: true },
      });
      const task = await prisma.task.create({
        data: { projectId: project.id, columnId: project.columns[0].id, title: 't' },
      });
      const objects = app.storage.objects.size;
      const cases: Array<[string, string, Record<string, string>, number]> = [
        ['不在私人頻道裡', u.carl, { channelId: channels.priv }, 403],
        ['owner 也不能傳進自己不在的私人頻道', u.boss, { channelId: channels.priv }, 403],
        ['看得到公開頻道但沒加入', u.carl, { channelId: channels.pub }, 403],
        ['頻道不存在', u.amy, { channelId: randomUUID() }, 404],
        ['頻道已刪除', u.amy, { channelId: channels.gone }, 404],
        ['頻道在別的工作空間（兩邊都是成員）', u.amy, { channelId: foreign.id }, 403],
        ['任務在別的工作空間', u.amy, { taskId: task.id }, 403],
        ['任務不存在', u.amy, { taskId: randomUUID() }, 403],
        ['沒帶 workspaceId', u.amy, { workspaceId: '' }, 400],
        ['已經不支援的 messageId：不可以默默變成整個工作空間看得到', u.amy, { messageId: randomUUID() }, 400],
      ];
      for (const [label, as, query, status] of cases) {
        const res = await app.upload(as, { workspaceId: ws, ...query }, { name: 'a.txt' });
        expect([label, res.status]).toEqual([label, status]);
      }
      expect(app.storage.objects.size).toBe(objects);
    });

    it('沒有檔案 → 400；空字串的參數等於沒帶', async () => {
      const none = await app.upload(u.amy, { workspaceId: ws }, { disposition: 'x="y"' });
      expect(none.status).toBe(400);
      const file = await add(u.amy, { channelId: '', taskId: '', folderPath: '', messageId: '' });
      expect(file).toMatchObject({ channelId: null, taskId: null, folderPath: null, messageId: null });
    });

    it('資料列寫不進去時，不會留下沒人認領的物件', async () => {
      const objects = app.storage.objects.size;
      const create = jest.spyOn(prisma.file, 'create').mockRejectedValueOnce(new Error('db down') as never);
      try {
        expect((await app.upload(u.amy, { workspaceId: ws }, { name: 'a.txt' })).status).toBe(500);
      } finally {
        create.mockRestore();
      }
      expect(app.storage.objects.size).toBe(objects);
    });
  });

  describe('刪除', () => {
    it.each([
      ['carl', 403],
      ['hr', 403],
      ['bob', 403],
      ['amy', 200],
      ['admin', 200],
      ['boss', 200],
    ] as const)('amy 上傳到公開頻道的檔案，%s 來刪 → %i', async (who, status) => {
      const file = await add(u.amy, { channelId: channels.pub });
      const key = (await rowOf(file.id)).objectKey!;
      expect((await app.call(u[who], 'DELETE', `/files/${file.id}`)).status).toBe(status);
      const gone = status === 200;
      expect((await rowOf(file.id)).deletedAt !== null).toBe(gone);
      expect(app.storage.objects.has(key)).toBe(!gone);
      // 之前拿到的網址：刪掉就失效，沒刪掉照樣能開
      expect((await app.call(null, 'GET', file.url)).status).toBe(gone ? 404 : 200);
      expect((await app.call(u.amy, 'GET', `/files/${file.id}`)).status).toBe(gone ? 404 : 200);
      if (gone) expect((await app.call(u.amy, 'DELETE', `/files/${file.id}`)).status).toBe(404);
    });

    it('物件儲存暫時連不上：檔案照樣刪掉，網址失效', async () => {
      const file = await add(u.amy);
      const remove = jest.spyOn(app.storage, 'remove').mockRejectedValueOnce(new Error('storage down'));
      expect((await app.call(u.amy, 'DELETE', `/files/${file.id}`)).status).toBe(200);
      expect(remove).toHaveBeenCalled();
      expect((await app.call(null, 'GET', file.url)).status).toBe(404);
      remove.mockRestore();
    });
  });

  describe('沒送出的聊天附件', () => {
    const HOUR = 3600_000;

    it('上傳到頻道超過 24 小時還沒附到訊息上：收掉，檔案庫、單筆、網址、物件都沒有了；其他檔案不動', async () => {
      const word = `${tag}-unsent`;
      const now = new Date();
      const aged = async (query: Record<string, string>, hours: number, data: Record<string, unknown> = {}) => {
        const file = await add(u.amy, query, { name: `${word} ${Object.keys(data)[0] ?? ''}${hours}.txt` });
        await prisma.file.update({
          where: { id: file.id },
          data: { createdAt: new Date(now.getTime() - hours * HOUR), ...data },
        });
        return file;
      };
      const message = await prisma.message.create({
        data: { channelId: channels.priv, senderId: u.amy, type: 'file' },
      });
      const unsent = await aged({ channelId: channels.priv }, 25);
      const kept = {
        還不到一天: await aged({ channelId: channels.priv }, 23),
        已經附在訊息上: await aged({ channelId: channels.priv }, 25, { messageId: message.id }),
        直接傳進檔案庫: await aged({}, 25),
        整理進資料夾: await aged({ channelId: channels.priv }, 25, { folderPath: word }),
      };
      const listed = async () =>
        (await app.call(u.bob, 'GET', `/files/workspace/${ws}/browse?search=${word}`)).body.items.map((f: any) => f.id);
      expect(await listed()).toContain(unsent.id);

      expect(await app.app.get(FilesService).sweepUnsentUploads(now)).toBeGreaterThanOrEqual(1);

      expect((await rowOf(unsent.id)).deletedAt).toEqual(now);
      expect(app.storage.objects.has(`${ws}/${unsent.id}`)).toBe(false);
      expect((await app.call(u.amy, 'GET', `/files/${unsent.id}`)).status).toBe(404);
      expect((await app.call(null, 'GET', unsent.url)).status).toBe(404);
      expect((await listed()).sort()).toEqual(Object.values(kept).map((f) => f.id).sort());
      for (const [label, file] of Object.entries(kept)) {
        expect([label, (await rowOf(file.id)).deletedAt]).toEqual([label, null]);
        expect([label, app.storage.objects.has(`${ws}/${file.id}`)]).toEqual([label, true]);
      }
      // 再跑一次不會重複處理
      const again = new Date(now.getTime() + 1000);
      await app.app.get(FilesService).sweepUnsentUploads(again);
      expect((await rowOf(unsent.id)).deletedAt).toEqual(now);
    });

    it('排程每小時呼叫一次；清理出錯不會讓排程掛掉', async () => {
      const service = app.app.get(FilesService);
      const sweep = jest.spyOn(service, 'sweepUnsentUploads').mockRejectedValueOnce(new Error('db down'));
      try {
        await expect(app.app.get(UnsentUploadsSweeper).tick()).resolves.toBeUndefined();
        expect(sweep).toHaveBeenCalledWith(expect.any(Date));
      } finally {
        sweep.mockRestore();
      }
    });
  });

  describe('回給客戶端的內容', () => {
    it('每個接口都只有 FileDto 的欄位；資料庫的 url、objectKey、internal 不外流，舊檔也一樣', async () => {
      const word = `${tag}-dto`;
      const legacyKey = `${ws}/1700000000000-${word} 舊 #1 50%.txt`;
      app.storage.objects.set(legacyKey, Buffer.from('legacy content'));
      const legacy = await prisma.file.create({
        data: {
          workspaceId: ws,
          uploaderId: u.amy,
          channelId: channels.priv,
          fileName: `${word} 舊 #1 50%.txt`,
          fileType: 'text/plain',
          fileSize: 14,
          url: `minio:9000/test-bucket/${legacyKey}`,
          folderPath: word,
        },
      });
      const uploaded = await add(u.amy, { folderPath: word }, { name: `${word}.txt` });
      const json = { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folderPath: word }) };
      const replies: Record<string, any[]> = {
        上傳: [uploaded],
        列表: (await app.call(u.amy, 'GET', `/files/workspace/${ws}`)).body,
        檔案庫: (await app.call(u.amy, 'GET', `/files/workspace/${ws}/browse?folderPath=${word}`)).body.items,
        搜尋: (await app.call(u.amy, 'GET', `/search?workspaceId=${ws}&q=${word}`)).body.files,
        單筆: [(await app.call(u.amy, 'GET', `/files/${legacy.id}`)).body],
        移動: [(await app.call(u.amy, 'PATCH', `/files/${legacy.id}/folder`, json)).body],
      };
      // 舊檔打得開：從舊網址反推路徑
      const opened = await app.call(null, 'GET', replies.單筆[0].url);
      expect([opened.status, opened.bytes.toString()]).toEqual([200, 'legacy content']);
      replies.刪除 = [(await app.call(u.amy, 'DELETE', `/files/${legacy.id}`)).body];
      expect(app.storage.objects.has(legacyKey)).toBe(false);

      for (const [endpoint, list] of Object.entries(replies)) {
        expect([endpoint, list.length > 0]).toEqual([endpoint, true]);
        const extra = endpoint === '檔案庫' ? ['channel', 'uploader'] : [];
        for (const file of list) {
          expect([endpoint, Object.keys(file).sort()]).toEqual([endpoint, [...DTO_KEYS, ...extra].sort()]);
          expect(file.url).toMatch(new RegExp(`^/files/${file.id}/content\\?exp=\\d+&sig=[\\w-]+$`));
        }
        expect(JSON.stringify(list)).not.toMatch(/minio|test-bucket|1700000000000/);
      }
    });

    it('檔案庫另外帶上傳者與頻道；私訊顯示對方的名字，不是內部代號', async () => {
      const folderPath = `${tag}-labels`;
      const inDm = await add(u.amy, { folderPath, channelId: channels.dm });
      const inPriv = await add(u.amy, { folderPath, channelId: channels.priv });
      const library = await add(u.bob, { folderPath });
      const labels = async (as: string) => {
        const { items } = (await app.call(as, 'GET', `/files/workspace/${ws}/browse?folderPath=${folderPath}`)).body;
        return Object.fromEntries(items.map((f: any) => [f.id, [f.uploader.displayName, f.channel]]));
      };
      expect(await labels(u.amy)).toEqual({
        [inDm.id]: ['amy', { id: channels.dm, displayName: 'bob' }],
        [inPriv.id]: ['amy', { id: channels.priv, displayName: 'priv' }],
        [library.id]: ['bob', null],
      });
      expect((await labels(u.bob))[inDm.id]).toEqual(['amy', { id: channels.dm, displayName: 'amy' }]);
      const { items } = (await app.call(u.amy, 'GET', `/files/workspace/${ws}/browse?folderPath=${folderPath}`)).body;
      expect(Object.keys(items[0].uploader).sort()).toEqual(['avatarUrl', 'displayName', 'id', 'username']);
    });
  });

  describe('檔案庫的篩選', () => {
    const browse = async (query: Record<string, string>) => {
      const { items, total } = (await app.call(u.amy, 'GET', `/files/workspace/${ws}/browse?${new URLSearchParams(query)}`)).body;
      return { names: items.map((f: any) => f.fileName).sort(), total };
    };

    it('% 與 _ 就是這兩個字，不是萬用字元；反斜線與 NUL 不會弄壞查詢', async () => {
      const names = [`${tag}100%.txt`, `${tag}100x.txt`, `${tag}a_b.txt`, `${tag}axb.txt`, `${tag}c\\d.txt`];
      // 反斜線在 multipart 的檔名裡是路徑分隔，只能直接寫資料庫
      for (const fileName of names) {
        await prisma.file.create({
          data: { workspaceId: ws, uploaderId: u.amy, fileName, fileType: 'text/plain', fileSize: 1, url: '' },
        });
      }
      const found = async (search: string) => (await browse({ search })).names;
      expect(await found(`${tag}100%`)).toEqual([`${tag}100%.txt`]);
      expect(await found(`${tag}a_b`)).toEqual([`${tag}a_b.txt`]);
      expect(await found(`${tag}c\\d`)).toEqual([`${tag}c\\d.txt`]);
      expect(await found(`${tag}100\u0000%`)).toEqual([`${tag}100%.txt`]);
      expect(await found(`${tag}\\`)).toEqual([]);
      expect(await found(`${tag.toUpperCase()}A_B`)).toEqual([`${tag}a_b.txt`]);
    });

    it('類別、資料夾、關鍵字一起用時全部都要符合', async () => {
      const mine = `${tag}-mix`;
      await add(u.amy, { folderPath: mine }, { name: 'note.txt', type: 'text/plain' });
      await add(u.amy, { folderPath: `${mine}/sub` }, { name: 'note2.txt', type: 'text/plain' });
      await add(u.amy, { folderPath: mine }, { name: 'note.png', type: 'image/png' });
      await add(u.amy, { folderPath: `${tag}-elsewhere` }, { name: 'note3.txt', type: 'text/plain' });
      expect(await browse({ folderPath: mine, type: 'doc' })).toEqual({ names: ['note.txt', 'note2.txt'], total: 2 });
      expect(await browse({ folderPath: mine, type: 'doc', search: 'note2' })).toEqual({ names: ['note2.txt'], total: 1 });
      expect(await browse({ folderPath: mine, type: 'other' })).toEqual({ names: [], total: 0 });
      expect((await browse({ folderPath: '', type: 'doc', search: 'note' })).names).not.toContain('note.txt');
    });

    it('資料夾名稱裡的 _ 不會比對到別的資料夾', async () => {
      await add(u.amy, { folderPath: `/${tag}f_1//sub/` }, { name: 'in.txt' });
      await add(u.amy, { folderPath: `${tag}fx1/sub` }, { name: 'out.txt' });
      expect(await browse({ folderPath: `${tag}f_1` })).toEqual({ names: ['in.txt'], total: 1 });
    });
  });
});
