import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../common/clock';
import { RealtimeService } from '../realtime/realtime.service';
import { ChannelSummaryService } from './channel-summary.service';
import { Db, ensureChannelAdmin, lockChannels, softDeleteChannel } from './channel-tx';

/** `tidy` 做了什麼；commit 之後交給 `announce`。 */
export interface Departure {
  /** 還在的頻道：人數變了。 */
  remaining: string[];
  /** 沒人了而刪掉的私人頻道。 */
  deleted: string[];
  /** 接手管理的人。 */
  promoted: Array<{ channelId: string; userId: string }>;
}

const NOTHING: Departure = { remaining: [], deleted: [], promoted: [] };

/**
 * 有人不是從頻道接口離開（離職、被移出工作空間）時，把他待過的頻道收拾好，
 * 規則跟 `ChannelsService` 的離開頻道一樣：沒有管理員就由最早加入的人接手，私人頻道沒人了就刪除並讓出名稱。
 */
@Injectable()
export class ChannelDepartureService {
  private readonly logger = new Logger(ChannelDepartureService.name);

  constructor(
    private readonly summaries: ChannelSummaryService,
    private readonly realtime: RealtimeService,
    private readonly clock: Clock,
  ) {}

  /** 這個人加入的頻道（不含私訊：私訊沒有管理員，也不會刪）。在移除他之前呼叫。 */
  async channelsOf(tx: Db, userId: string, workspaceId?: string): Promise<string[]> {
    const channels = await tx.channel.findMany({
      where: { workspaceId, deletedAt: null, type: { not: 'dm' }, members: { some: { userId } } },
      select: { id: true },
    });
    return channels.map((c) => c.id);
  }

  /** 在移除他的同一個交易裡、移除之後呼叫。 */
  async tidy(tx: Db, channelIds: string[]): Promise<Departure> {
    if (channelIds.length === 0) return NOTHING;
    await lockChannels(tx, channelIds);
    const channels = await tx.channel.findMany({
      where: { id: { in: channelIds }, deletedAt: null, type: { not: 'dm' } },
      select: { id: true, workspaceId: true, name: true, type: true },
    });
    const outcome: Departure = { remaining: [], deleted: [], promoted: [] };
    for (const channel of channels) {
      const { inhabited, promoted } = await ensureChannelAdmin(tx, channel);
      if (promoted) outcome.promoted.push({ channelId: channel.id, userId: promoted });
      if (!inhabited && channel.type === 'private') {
        await softDeleteChannel(tx, channel, this.clock.now());
        outcome.deleted.push(channel.id);
      } else {
        outcome.remaining.push(channel.id);
      }
    }
    return outcome;
  }

  /** commit 之後呼叫：告訴留下來的人人數變了、誰接手管理。移除已經完成了，這裡失敗只記 log。 */
  async announce({ remaining, deleted, promoted }: Departure): Promise<void> {
    for (const channelId of deleted) this.realtime.closeChannel(channelId);
    try {
      await Promise.all([
        ...remaining.map((channelId) => this.summaries.announceUpdated(channelId)),
        ...promoted.map(({ channelId, userId }) => this.summaries.announcePromoted(channelId, userId)),
      ]);
    } catch (err) {
      this.logger.warn(`departure announce failed: ${(err as Error).message}`);
    }
  }
}
