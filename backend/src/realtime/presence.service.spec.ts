import { SocketRegistry } from '../auth/socket-registry';
import { OFFLINE_GRACE_MS, PresenceService } from './presence.service';

describe('PresenceService', () => {
  let registry: SocketRegistry;
  let presence: PresenceService;
  let offline: string[];
  const socket = (id: string) => ({ id, disconnect: jest.fn() });

  beforeEach(() => {
    jest.useFakeTimers();
    registry = new SocketRegistry();
    presence = new PresenceService(registry);
    offline = [];
    presence.onOffline((userId) => offline.push(userId));
  });
  afterEach(() => {
    presence.onModuleDestroy();
    jest.useRealTimers();
  });

  it('第一條連線就算上線，最後一條斷掉滿 10 秒才算離線', () => {
    const [a, b] = [socket('a'), socket('b')];
    expect(presence.isOnline('u')).toBe(false);
    registry.add('u', a);
    registry.add('u', b);
    expect(presence.isOnline('u')).toBe(true);

    registry.remove('u', a);
    jest.advanceTimersByTime(OFFLINE_GRACE_MS * 2);
    expect(offline).toEqual([]);

    registry.remove('u', b);
    jest.advanceTimersByTime(OFFLINE_GRACE_MS - 1);
    expect(presence.isOnline('u')).toBe(true);
    expect(offline).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(presence.isOnline('u')).toBe(false);
    expect(offline).toEqual(['u']);
  });

  it('寬限期內換一條新連線：不會變離線，之後再斷要重新計時', () => {
    const [a, b] = [socket('a'), socket('b')];
    registry.add('u', a);
    registry.remove('u', a);
    jest.advanceTimersByTime(OFFLINE_GRACE_MS - 1);
    registry.add('u', b);
    jest.advanceTimersByTime(OFFLINE_GRACE_MS * 2);
    expect(offline).toEqual([]);
    expect(presence.isOnline('u')).toBe(true);

    registry.remove('u', b);
    jest.advanceTimersByTime(OFFLINE_GRACE_MS - 1);
    expect(offline).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(offline).toEqual(['u']);
  });

  it('被強制斷線（離職）也會變離線，只通知一次', () => {
    const a = socket('a');
    a.disconnect.mockImplementation(() => registry.remove('u', a));
    registry.add('u', a);
    expect(registry.disconnectUser('u')).toBe(1);
    jest.advanceTimersByTime(OFFLINE_GRACE_MS);
    expect(offline).toEqual(['u']);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('後端關閉時不留計時器', () => {
    const a = socket('a');
    registry.add('u', a);
    registry.remove('u', a);
    expect(jest.getTimerCount()).toBe(1);
    presence.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
  });
});
