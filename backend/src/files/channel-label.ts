import { Prisma } from '@prisma/client';

/**
 * 檔案庫與搜尋結果要顯示「在哪個頻道」。查詢時用 `channelLabelSelect` 選欄位，再用 `channelDisplayName` 算名稱：
 * 公開與私人頻道就是名字；私訊的名字是內部代號，改用其他人的顯示名稱以「、」連起來。
 */
export const channelLabelSelect = (viewerId: string) =>
  ({
    id: true,
    name: true,
    type: true,
    // 只有私訊才需要成員；公開頻道人多，不要每一筆都把整份名單撈出來
    members: {
      where: { userId: { not: viewerId }, channel: { type: 'dm' } },
      orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
      select: { user: { select: { displayName: true } } },
    },
  }) satisfies Prisma.ChannelSelect;

export type ChannelLabel = Prisma.ChannelGetPayload<{ select: ReturnType<typeof channelLabelSelect> }>;

export function channelDisplayName(channel: ChannelLabel): string {
  if (channel.type !== 'dm') return channel.name;
  return channel.members.map((m) => m.user.displayName).join('、') || '私訊';
}
