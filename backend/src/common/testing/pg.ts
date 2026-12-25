import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';

/**
 * 在真的 Postgres 上跑的測試（檔名一律 `*.pg.spec.ts`）。
 *
 * 沒設 `TEST_DATABASE_URL` 就整組跳過，`npm test` 不需要資料庫；CI 的 `backend-postgres` job 會先
 * `prisma migrate deploy` 再跑全部 `*.pg.spec.ts`。
 * 每個測試檔用 `seedWorkspace` 建自己的工作空間與使用者，不清別人的資料，所以可以平行跑。
 */
export const pgUrl = process.env.TEST_DATABASE_URL;

export function describePg(name: string, fn: (prisma: PrismaClient) => void): void {
  const suite = pgUrl ? describe : describe.skip;
  suite(name, () => {
    jest.setTimeout(60_000);
    // 跳過時也要能載入檔案，所以沒有網址時給一個不會真的連線的位址
    const prisma = new PrismaClient({ datasourceUrl: pgUrl ?? 'postgresql://skipped@127.0.0.1:1/skipped' });
    afterAll(() => prisma.$disconnect());
    fn(prisma);
  });
}

export interface SeededWorkspace<N extends string> {
  workspaceId: string;
  /** 名字 → 使用者 id。第一個名字是工作空間 owner，其他人是 member。 */
  users: Record<N, string>;
}

/** 建一個工作空間；`names[0]` 是 owner，其餘是 member。username 帶隨機尾碼，不會跟別的測試撞名。 */
export async function seedWorkspace<N extends string>(
  prisma: PrismaClient,
  names: readonly [N, ...N[]],
): Promise<SeededWorkspace<N>> {
  const tag = randomUUID().slice(0, 8);
  const users = {} as Record<N, string>;
  for (const name of names) users[name] = await seedUser(prisma, name, tag);
  const workspace = await prisma.workspace.create({
    data: {
      name: `ws-${tag}`,
      slug: `ws-${tag}`,
      ownerId: users[names[0]],
      members: {
        create: names.map((name, i) => ({ userId: users[name], role: i === 0 ? 'owner' : 'member' })),
      },
    },
  });
  return { workspaceId: workspace.id, users };
}

/** 建一個不屬於任何工作空間的使用者，回傳 id。 */
export async function seedUser(prisma: PrismaClient, name: string, tag = randomUUID().slice(0, 8)): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `${name}-${tag}@pg.test`, username: `${name}_${tag}`, displayName: name },
  });
  return user.id;
}
