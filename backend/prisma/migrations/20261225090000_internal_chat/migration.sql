-- Internal chat: default channel, idempotent sends, per-channel file visibility, whiteboard thumbnails.

-- AlterTable
ALTER TABLE "channels" ADD COLUMN     "isDefault" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "clientId" TEXT;

-- AlterTable
ALTER TABLE "whiteboard_pages" ADD COLUMN     "thumbnailAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "files" ADD COLUMN     "channelId" TEXT,
ADD COLUMN     "internal" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "objectKey" TEXT;

-- CreateIndex
CREATE INDEX "channel_members_userId_idx" ON "channel_members"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "messages_senderId_clientId_key" ON "messages"("senderId", "clientId");

-- CreateIndex
CREATE INDEX "mentions_userId_read_idx" ON "mentions"("userId", "read");

-- CreateIndex
CREATE INDEX "mentions_messageId_idx" ON "mentions"("messageId");

-- CreateIndex
CREATE INDEX "files_channelId_idx" ON "files"("channelId");

-- CreateIndex
CREATE INDEX "files_messageId_idx" ON "files"("messageId");

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (Prisma cannot express partial unique indexes): at most one default channel per workspace.
CREATE UNIQUE INDEX "channels_default_key" ON "channels"("workspaceId") WHERE "isDefault";

-- Backfill 1: files that are already linked to a message take that message's channel.
UPDATE "files" AS f
SET "channelId" = m."channelId"
FROM "messages" AS m
JOIN "channels" AS c ON c."id" = m."channelId"
WHERE f."channelId" IS NULL
  AND f."messageId" = m."id"
  AND c."workspaceId" = f."workspaceId";

-- Backfill 2: chat attachments used to be recorded only in the message metadata, so the file library showed
-- attachments from private channels to the whole workspace. Only the uploader's own message counts, and the
-- earliest one wins when the same file was sent more than once.
UPDATE "files" AS f
SET "channelId" = src."channelId",
    "messageId" = COALESCE(f."messageId", src."messageId")
FROM (
    SELECT DISTINCT ON (f2."id") f2."id" AS "fileId", m."channelId", m."id" AS "messageId"
    FROM "files" AS f2
    JOIN "messages" AS m ON m."metadata"->>'fileId' = f2."id" AND m."senderId" = f2."uploaderId"
    JOIN "channels" AS c ON c."id" = m."channelId" AND c."workspaceId" = f2."workspaceId"
    WHERE f2."channelId" IS NULL
    ORDER BY f2."id", m."createdAt", m."id"
) AS src
WHERE f."id" = src."fileId";

-- Backfill 3: every whiteboard save used to add a new thumbnail row to the file library.
UPDATE "files"
SET "internal" = true
WHERE "fileType" = 'image/png'
  AND "fileName" ~ '^whiteboard-page-[0-9a-f-]{36}\.png$';
