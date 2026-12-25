import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageConnection, type PageConnectionOptions } from '../page_connection';
import { PageSync, type SyncState } from '../page_sync';
import { TestBackend } from '../testing/backend';
import { PlainCanvas, rect } from '../testing/elements';

/** 真的連線、真的同步引擎，只有畫布沒有畫面。 */
class Client {
  readonly canvas = new PlainCanvas();
  state: SyncState = { online: false, pending: false, refused: new Map() };
  readonly history: boolean[] = [];
  readonly events = {
    onPointer: vi.fn(),
    onCollaborators: vi.fn(),
    onRemoved: vi.fn(),
  };
  readonly sync: PageSync;
  readonly connection: PageConnection;

  constructor(backend: TestBackend, options: Partial<PageConnectionOptions> = {}) {
    this.sync = new PageSync({
      canvas: this.canvas,
      push: (elements) => this.connection.push(elements),
      onUnsent: () => undefined,
      onState: (state) => {
        if (state.online !== this.state.online) this.history.push(state.online);
        this.state = state;
      },
    });
    this.canvas.onChange = () => this.sync.changed();
    this.connection = new PageConnection({
      origin: backend.origin,
      boardId: 'board',
      pageId: 'page',
      token: async () => backend.token,
      onJoined: ({ elements, awayMs }) => this.sync.connected(elements, awayMs),
      onLost: () => this.sync.disconnected(),
      onUpdate: (elements) => this.sync.receive(elements),
      ...this.events,
      ...options,
    });
  }

  close() {
    this.sync.dispose();
    this.connection.close();
  }
}

describe('PageConnection（即時連線）', () => {
  let backend: TestBackend;
  const clients: Client[] = [];
  const open = (options?: Partial<PageConnectionOptions>) => {
    const client = new Client(backend, options);
    clients.push(client);
    return client;
  };
  const online = async (client: Client) => {
    await vi.waitFor(() => expect(client.state.online).toBe(true), { timeout: 10_000, interval: 10 });
    return client;
  };
  const eventually = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 20 });

  beforeEach(async () => {
    backend = await new TestBackend().start();
  });
  afterEach(async () => {
    for (const client of clients.splice(0)) client.close();
    await backend.stop();
  });

  it('token 到期被斷線 → 跟宿主要新的 token 重連，中間畫的補送，之後繼續存', async () => {
    const hostTokens = ['token-1', 'token-2'];
    // 重連是馬上的（斷線只有幾毫秒），所以讓宿主晚一點才給新的 token，才畫得到「中間」
    let giveNewToken = () => {};
    const waiting = new Promise<void>((resolve) => (giveNewToken = resolve));
    const token = vi.fn(async () => {
      const call = Math.min(token.mock.calls.length, 2);
      if (call === 2) await waiting;
      return hostTokens[call - 1];
    });
    const a = await online(open({ token }));
    const b = await online(open());
    a.canvas.draw(rect('before'));
    await eventually(() => expect(b.canvas.visible()).toEqual(['before']));

    backend.expire('token-2');
    await eventually(() => expect(token).toHaveBeenCalledTimes(2)); // 已經在重連，等宿主的 token
    expect(a.state.online).toBe(false);
    a.canvas.draw(rect('while-reconnecting'));
    giveNewToken();
    await online(a);
    expect(a.history).toEqual([true, false, true]);
    expect(token).toHaveBeenCalledTimes(2);
    expect(backend.seenTokens).toEqual(['token-1', 'token-1', 'token-2', 'token-2']); // 兩個人各連兩次
    a.canvas.draw(rect('after'));
    await eventually(() => {
      expect([...backend.elements.keys()]).toEqual(['before', 'while-reconnecting', 'after']);
      expect(b.canvas.visible()).toEqual(['before', 'while-reconnecting', 'after']);
      expect(a.state.pending).toBe(false);
    });
  });

  it('宿主一時給不出 token、或 token 不被接受 → 一直重試，拿到有效的就恢復', async () => {
    const token = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('host did not answer'))
      .mockResolvedValueOnce('expired')
      .mockImplementation(async () => backend.token);
    const a = open({ token });
    a.canvas.draw(rect('x'));
    await online(a);
    await eventually(() => expect(backend.elements.has('x')).toBe(true));
    expect(token).toHaveBeenCalledTimes(3);
  });

  it('後端重啟、最後幾秒的內容沒存到 → 自己連回來補送，期間畫的也不會掉', async () => {
    const a = await online(open());
    a.canvas.draw(rect('saved'), rect('lost'));
    await eventually(() => expect(backend.elements.has('lost')).toBe(true));
    await backend.stop();
    await eventually(() => expect(a.state.online).toBe(false));
    backend.elements.delete('lost');
    a.canvas.draw(rect('offline'));
    await backend.start();
    await online(a);
    await eventually(() => expect([...backend.elements.keys()].sort()).toEqual(['lost', 'offline', 'saved']));
  });

  it('送出後一直等不到回應 → 換一條新的連線再送', async () => {
    const a = await online(open({ ackTimeoutMs: 300 }));
    backend.answers = false;
    a.canvas.draw(rect('x'));
    await eventually(() => expect(a.history).toEqual([true, false, true]));
    expect(a.state.pending).toBe(true);
    backend.answers = true;
    await eventually(() => expect(backend.elements.has('x')).toBe(true));
  });

  it('還沒加入頁面時不會把改動先送出去', async () => {
    const a = open();
    await expect(a.connection.push([rect('x')])).rejects.toThrow('offline');
    await online(a);
    expect(backend.elements.size).toBe(0);
  });

  it('看得到別人的游標與進出', async () => {
    const a = await online(open());
    const b = await online(open());
    await eventually(() => expect(a.events.onCollaborators.mock.lastCall![0]).toHaveLength(2));
    b.connection.sendCursor({ pointer: { x: 3, y: 4, tool: 'pointer' }, button: 'up', selectedElementIds: { k: true } });
    await eventually(() =>
      expect(a.events.onPointer).toHaveBeenCalledWith(
        expect.objectContaining({ socketId: b.connection.socketId, pointer: { x: 3, y: 4, tool: 'pointer' } }),
      ),
    );
    expect(b.events.onPointer).not.toHaveBeenCalled();
  });

  it('這一頁被刪掉、或打不開 → 通知一次，不再重連', async () => {
    const a = await online(open());
    const missing = open({ pageId: 'missing' });
    backend.removePage('page');
    await eventually(() => {
      expect(a.events.onRemoved).toHaveBeenCalledTimes(1);
      expect(missing.events.onRemoved).toHaveBeenCalledTimes(1);
    });
    const { joins } = backend;
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(backend.joins).toBe(joins);
    expect(a.state.online).toBe(false);
  });
});
