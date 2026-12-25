import { Provider } from '@nestjs/common';
import { ChannelDepartureService } from '../../channels/channel-departure.service';
import { PresenceService } from '../presence.service';
import { RealtimeService } from '../realtime.service';

// 給「重點不是即時事件」的單元測試用（只給 *.spec.ts）。即時事件本身用真的 socket 測，見 chat-harness.ts。

/** 每個呼叫都只記下來；沒有人在線上。 */
export const fakeRealtime = () =>
  ({
    bind: jest.fn(),
    toChannel: jest.fn(),
    toUser: jest.fn(),
    isConnected: jest.fn(() => false),
    admit: jest.fn(async () => undefined),
    sync: jest.fn(async () => undefined),
    evictFromChannel: jest.fn(),
    evictFromWorkspace: jest.fn(),
    closeChannel: jest.fn(),
  }) satisfies Record<keyof RealtimeService, jest.Mock> as unknown as jest.Mocked<RealtimeService>;

export const fakePresence = () => ({ isOnline: () => false }) as unknown as PresenceService;

/** 離職、移出工作空間時收拾頻道：聊天的資料表不在這些測試裡，什麼都不做。真的行為見 employees/offboarding-channels.pg.spec.ts 與 workspaces/workspaces.pg.spec.ts。 */
export const fakeDepartures = () =>
  ({
    channelsOf: jest.fn(async () => []),
    tidy: jest.fn(async () => ({ remaining: [], deleted: [], promoted: [] })),
    announce: jest.fn(async () => undefined),
  }) satisfies Record<keyof ChannelDepartureService, jest.Mock> as unknown as jest.Mocked<ChannelDepartureService>;

export const realtimeStubs = (): Provider[] => [
  { provide: RealtimeService, useValue: fakeRealtime() },
  { provide: PresenceService, useValue: fakePresence() },
  { provide: ChannelDepartureService, useValue: fakeDepartures() },
];
