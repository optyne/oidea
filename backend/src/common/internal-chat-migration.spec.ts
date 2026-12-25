import { readFileSync } from 'fs';
import { join } from 'path';

/** 20261225090000_internal_chat 裡手寫的部分（Prisma 產生不出來）：釘住，避免重產 SQL 時被弄掉。 */
describe('migration 20261225090000_internal_chat（手寫部分）', () => {
  const sql = readFileSync(
    join(__dirname, '../../prisma/migrations/20261225090000_internal_chat/migration.sql'),
    'utf8',
  ).replace(/\r\n/g, '\n');

  it('每個工作空間最多一個預設頻道', () => {
    expect(sql).toContain('CREATE UNIQUE INDEX "channels_default_key" ON "channels"("workspaceId") WHERE "isDefault";');
  });

  it('舊附件的頻道回填：只認上傳者自己發的訊息，而且要在同一個工作空間', () => {
    expect(sql).toContain(`m."metadata"->>'fileId' = f2."id" AND m."senderId" = f2."uploaderId"`);
    expect(sql).toContain('c."workspaceId" = f2."workspaceId"');
    expect(sql).toContain('f."messageId" = m."id"');
  });

  it('舊的白板縮圖標成內部檔案', () => {
    expect(sql).toContain(`"fileName" ~ '^whiteboard-page-[0-9a-f-]{36}\\.png$'`);
  });
});
