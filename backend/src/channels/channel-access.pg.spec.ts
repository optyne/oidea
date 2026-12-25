import { HttpException } from '@nestjs/common';
import { describePg, seedUser, seedWorkspace } from '../common/testing/pg';
import { ChannelAccessService } from './channel-access.service';

describePg('ChannelAccessService（真的 Postgres）', (prisma) => {
  const access = new ChannelAccessService(prisma as any);
  let workspaceId: string;
  let u: Record<'owner' | 'insider' | 'colleague' | 'leaver', string>;
  let outsider: string;
  const ids = {} as Record<'pub' | 'priv' | 'dm' | 'gone', string>;

  const status = (p: Promise<unknown>) =>
    p.then(
      () => 200,
      (e) => (e instanceof HttpException ? e.getStatus() : e),
    );

  beforeAll(async () => {
    const seeded = await seedWorkspace(prisma, ['owner', 'insider', 'colleague', 'leaver']);
    workspaceId = seeded.workspaceId;
    u = seeded.users;
    outsider = await seedUser(prisma, 'outsider');
    const make = async (key: keyof typeof ids, type: string, members: Array<[string, string]>, deletedAt?: Date) => {
      const row = await prisma.channel.create({
        data: {
          workspaceId,
          name: key,
          type,
          deletedAt,
          members: { create: members.map(([userId, role]) => ({ userId, role })) },
        },
      });
      ids[key] = row.id;
    };
    await make('pub', 'public', [[u.insider, 'admin'], [u.leaver, 'member']]);
    await make('priv', 'private', [[u.insider, 'admin'], [u.leaver, 'member']]);
    await make('dm', 'dm', [[u.owner, 'member'], [u.insider, 'member']]);
    await make('gone', 'public', [[u.insider, 'admin']], new Date());
    // 離職的人：頻道成員的列還在，但已經不是工作空間成員
    await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId: u.leaver } } });
  });

  it.each([
    // 誰, 頻道, 看, 發言, 管理
    ['insider', 'pub', 200, 200, 200],
    ['insider', 'priv', 200, 200, 200],
    ['insider', 'dm', 200, 200, 403],
    ['colleague', 'pub', 200, 403, 403],
    ['colleague', 'priv', 403, 403, 403],
    ['colleague', 'dm', 403, 403, 403],
    ['owner', 'pub', 200, 403, 200],
    ['owner', 'priv', 403, 403, 403],
    ['owner', 'dm', 200, 200, 403],
    ['leaver', 'pub', 403, 403, 403],
    ['leaver', 'priv', 403, 403, 403],
    ['insider', 'gone', 404, 404, 404],
  ] as const)('%s 對 %s：看 %i、發言 %i、管理 %i', async (who, channel, read, post, manage) => {
    expect(await status(access.assertCanRead(u[who], ids[channel]))).toBe(read);
    expect(await status(access.assertCanPost(u[who], ids[channel]))).toBe(post);
    expect(await status(access.assertCanManage(u[who], ids[channel]))).toBe(manage);
  });

  it('工作空間外的人什麼都看不到；不存在的頻道回 404', async () => {
    expect(await status(access.assertCanRead(outsider, ids.pub))).toBe(403);
    expect(await status(access.assertCanRead(u.insider, 'no-such-channel'))).toBe(404);
  });

  it('readableWhere 列出的頻道，跟逐一 assertCanRead 的結果完全相同', async () => {
    const everyone = [u.owner, u.insider, u.colleague, u.leaver, outsider];
    for (const userId of everyone) {
      const listed = await prisma.channel.findMany({
        where: { workspaceId, ...access.readableWhere(userId) },
        select: { id: true },
      });
      const allowed: string[] = [];
      for (const id of Object.values(ids)) {
        if ((await status(access.assertCanRead(userId, id))) === 200) allowed.push(id);
      }
      expect(listed.map((c) => c.id).sort()).toEqual(allowed.sort());
    }
  });
});
