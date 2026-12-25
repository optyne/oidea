import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostBridge, type HostHandlers } from '../bridge';

const ORIGIN = window.location.origin;
const INIT = {
  type: 'init',
  token: 't1',
  boardId: 'b',
  pageId: 'p',
  apiBase: 'https://api.example/api',
  user: { id: 'u1', displayName: '小明' },
  theme: 'dark',
};

/** 另一個視窗（上一層的宿主，或嵌在畫布裡的別的網站）。 */
const newWindow = () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  return frame.contentWindow!;
};

const deliver = (message: unknown, from: { source?: Window | null; origin?: string } = {}) =>
  window.dispatchEvent(
    new MessageEvent('message', {
      data: typeof message === 'string' ? message : JSON.stringify(message),
      source: from.source ?? null,
      origin: from.origin ?? '',
    }),
  );

describe('與宿主的橋', () => {
  const realParent = Object.getOwnPropertyDescriptor(window, 'parent')!;
  let handlers: { [K in keyof HostHandlers]: ReturnType<typeof vi.fn> };
  let bridge: HostBridge | null;
  /** 送給宿主的訊息。 */
  let sent: Record<string, unknown>[];

  const connect = () => {
    bridge = HostBridge.connect(handlers as unknown as HostHandlers);
    return bridge!;
  };
  const lastSent = () => sent[sent.length - 1];

  beforeEach(() => {
    sent = [];
    handlers = { onInit: vi.fn(), onTheme: vi.fn(), onFlush: vi.fn(async () => true) };
  });
  afterEach(() => {
    bridge?.close();
    Object.defineProperty(window, 'parent', realParent);
    delete window.OideaBridge;
    vi.useRealTimers();
  });

  describe('網頁版（畫布在 iframe 裡）', () => {
    let host: Window;
    const fromHost = (message: unknown) => deliver(message, { source: host, origin: ORIGIN });

    beforeEach(() => {
      host = newWindow();
      host.postMessage = ((message: string, target: string) => {
        expect(target).toBe(ORIGIN); // 指定網域，不用 *
        sent.push(JSON.parse(message));
      }) as Window['postMessage'];
      Object.defineProperty(window, 'parent', { value: host, configurable: true });
    });

    it('先說準備好了，再收宿主的設定；重複送的設定不理', () => {
      connect();
      expect(sent).toEqual([{ type: 'ready' }]);
      fromHost(INIT);
      fromHost({ ...INIT, pageId: 'other' });
      const { type: _, ...expected } = INIT;
      expect(handlers.onInit.mock.calls).toEqual([[expected]]);
    });

    it.each([
      ['別的網域', () => ({ source: host, origin: 'https://evil.example' })],
      ['同網域但不是宿主的視窗', () => ({ source: newWindow(), origin: ORIGIN })],
      ['嵌在畫布裡的網站', () => ({ source: newWindow(), origin: 'https://www.youtube.com' })],
      ['沒有來源的事件', () => ({ source: null, origin: '' })],
    ])('不收%s送來的設定、token 與指令', async (_name, from) => {
      const link = connect();
      const token = link.token();
      const requestId = lastSent().requestId;
      deliver(INIT, from());
      deliver({ type: 'flush' }, from());
      deliver({ type: 'theme', theme: 'dark' }, from());
      deliver({ type: 'token', requestId, token: 'stolen' }, from());
      expect(handlers.onInit).not.toHaveBeenCalled();
      expect(handlers.onFlush).not.toHaveBeenCalled();
      expect(handlers.onTheme).not.toHaveBeenCalled();
      fromHost({ type: 'token', requestId, token: 'real' });
      expect(await token).toBe('real');
    });

    it('每次都跟宿主要新的 token；同時要好幾次只問一次', async () => {
      const link = connect();
      const both = [link.token(), link.token()];
      const requests = () => sent.filter((m) => m.type === 'tokenRequest');
      expect(requests()).toHaveLength(1);
      fromHost({ type: 'token', requestId: 'someone-else', token: 'x' });
      fromHost({ type: 'token', requestId: requests()[0].requestId, token: 't2' });
      expect(await Promise.all(both)).toEqual(['t2', 't2']);

      const next = link.token();
      expect(requests()).toHaveLength(2);
      expect(requests()[1].requestId).not.toBe(requests()[0].requestId);
      fromHost({ type: 'token', requestId: requests()[1].requestId, token: 't3' });
      expect(await next).toBe('t3');
    });

    it('宿主沒有回應或已經登出 → 要 token 失敗，之後可以再要', async () => {
      vi.useFakeTimers();
      const link = connect();
      const silent = expect(link.token()).rejects.toThrow('did not answer');
      await vi.advanceTimersByTimeAsync(10_000);
      await silent;

      const signedOut = expect(link.token()).rejects.toThrow('signed out');
      fromHost({ type: 'token', requestId: lastSent().requestId, token: null });
      await signedOut;

      const again = link.token();
      fromHost({ type: 'token', requestId: lastSent().requestId, token: 'ok' });
      expect(await again).toBe('ok');
    });

    it('換深淺色；離開前要求送完，送完才回覆', async () => {
      connect();
      fromHost({ type: 'theme', theme: 'dark' });
      expect(handlers.onTheme).toHaveBeenCalledWith('dark');

      let finish!: (saved: boolean) => void;
      handlers.onFlush.mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
      fromHost({ type: 'flush' });
      await Promise.resolve();
      expect(lastSent()).toEqual({ type: 'ready' });
      finish(false);
      await vi.waitFor(() => expect(lastSent()).toEqual({ type: 'flushed', saved: false }));
    });

    it('看不懂的內容不會出錯', () => {
      connect();
      for (const junk of ['not json', 'null', '1', '[]', '{"type":"init","user":3}']) fromHost(junk);
      expect(handlers.onInit).toHaveBeenCalledTimes(1);
    });
  });

  describe('手機版（內嵌瀏覽器）', () => {
    beforeEach(() => {
      window.OideaBridge = { postMessage: (message) => sent.push(JSON.parse(message)) };
    });

    it('走宿主的通道送出，收宿主在頁面裡觸發的事件', async () => {
      const link = connect();
      link.send({ type: 'saved' });
      expect(sent).toEqual([{ type: 'ready' }, { type: 'saved' }]);
      deliver(INIT);
      expect(handlers.onInit).toHaveBeenCalledTimes(1);
      const token = link.token();
      deliver({ type: 'token', requestId: lastSent().requestId, token: 't2' });
      expect(await token).toBe('t2');
    });

    it('不收嵌在畫布裡的網站用 postMessage 送來的', () => {
      connect();
      deliver(INIT, { source: newWindow(), origin: 'https://www.youtube.com' });
      deliver(INIT, { source: newWindow(), origin: ORIGIN });
      expect(handlers.onInit).not.toHaveBeenCalled();
    });
  });

  it('直接用瀏覽器打開畫布網址（沒有宿主）→ 連不上', () => {
    expect(HostBridge.connect(handlers as unknown as HostHandlers)).toBeNull();
  });
});
