import { Provider } from '@nestjs/common';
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

export const realtimeStubs = (): Provider[] => [
  { provide: RealtimeService, useValue: fakeRealtime() },
  { provide: PresenceService, useValue: fakePresence() },
];
