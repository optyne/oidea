import { Module } from '@nestjs/common';
import { AutomationEngine } from '../automation/automation.engine';
import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { FilesModule } from '../files/files.module';
import { FilesApp, startFilesApp } from '../files/testing/files-app';
import { NotificationsService } from '../notifications/notifications.service';
import { TasksController } from './tasks.controller';
import { TasksService } from './tasks.service';

@Module({
  imports: [FilesModule],
  controllers: [TasksController],
  providers: [
    TasksService,
    { provide: AutomationEngine, useValue: {} },
    { provide: NotificationsService, useValue: {} },
  ],
})
class TasksUnderTest {}

describePg('任務附件', (prisma) => {
  let app: FilesApp;
  let ws: string;
  let u: Record<'boss' | 'amy' | 'carl' | 'outsider', string>;
  let taskId: string;
  const files = {} as Record<'open' | 'secret' | 'legacy' | 'deleted', any>;

  beforeAll(async () => {
    app = await startFilesApp(prisma, [TasksUnderTest]);
    const seeded = await seedWorkspace(prisma, ['boss', 'amy', 'carl']);
    ws = seeded.workspaceId;
    u = { ...seeded.users, outsider: await seedUser(prisma, 'outsider') };
    const channel = await prisma.channel.create({
      data: { workspaceId: ws, name: 'priv', type: 'private', members: { create: [{ userId: u.amy }] } },
    });
    const project = await prisma.project.create({
      data: { workspaceId: ws, name: 'p', columns: { create: { name: 'todo', position: 0 } } },
      include: { columns: true },
    });
    const task = await prisma.task.create({
      data: { projectId: project.id, columnId: project.columns[0].id, title: 't' },
    });
    taskId = task.id;
    const attach = async (name: keyof typeof files, query: Record<string, string> = {}) => {
      const res = await app.upload(u.amy, { workspaceId: ws, taskId, ...query }, { name: `${name}.txt` });
      expect(res.status).toBe(201);
      files[name] = res.body;
    };
    await attach('open');
    await attach('secret', { channelId: channel.id });
    await attach('deleted');
    expect((await app.call(u.amy, 'DELETE', `/files/${files.deleted.id}`)).status).toBe(200);
    app.storage.objects.set(`${ws}/1-old.txt`, Buffer.from('old'));
    const legacy = await prisma.file.create({
      data: {
        workspaceId: ws,
        uploaderId: u.amy,
        taskId,
        fileName: 'old.txt',
        fileType: 'text/plain',
        fileSize: 3,
        url: `minio:9000/test-bucket/${ws}/1-old.txt`,
      },
    });
    files.legacy = (await app.call(u.amy, 'GET', `/files/${legacy.id}`)).body;
  });
  afterAll(() => app.close());

  it('附件是 FileDto，網址不用登入就能開；資料庫的內部欄位不外流', async () => {
    const { status, body } = await app.call(u.amy, 'GET', `/tasks/${taskId}`);
    expect(status).toBe(200);
    expect(body.files).toEqual([files.open, files.secret, files.legacy]);
    for (const file of body.files) expect((await app.call(null, 'GET', file.url)).status).toBe(200);
    expect(JSON.stringify(body)).not.toMatch(/minio|objectKey|"internal"/);
    // 任務其餘的內容照舊，不會多出查權限用的專案資料
    expect(body).toMatchObject({ id: taskId, title: 't', comments: [], subtasks: [], tags: [], activities: [] });
    expect(body).not.toHaveProperty('project');
  });

  it('在私人頻道裡的附件，頻道外的人看不到；工作空間外的人一個都看不到', async () => {
    const attachments = async (as: string) => {
      const { status, body } = await app.call(as, 'GET', `/tasks/${taskId}`);
      return [status, body.files];
    };
    expect(await attachments(u.carl)).toEqual([200, [files.open, files.legacy]]);
    expect(await attachments(u.boss)).toEqual([200, [files.open, files.legacy]]);
    // 任務本身目前沒有權限檢查（誰都打得開），所以附件要自己擋
    expect(await attachments(u.outsider)).toEqual([200, []]);
  });
});
