import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardApi } from '../api';
import { rect } from '../testing/elements';

const reply = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

describe('BoardApi', () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const token = vi.fn<() => Promise<string>>();
  const api = () => new BoardApi('https://api.example/api', 'b1', token);
  const authorizations = () => fetch.mock.calls.map(([, init]) => (init!.headers as Record<string, string>).Authorization);

  beforeEach(() => {
    vi.useFakeTimers();
    fetch.mockReset();
    token.mockReset().mockImplementation(async () => `t${token.mock.calls.length}`);
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('每次呼叫前都拿目前有效的 token', async () => {
    fetch.mockImplementation(async () => reply(200, []));
    const board = api();
    await board.pages();
    await board.pages();
    expect(authorizations()).toEqual(['Bearer t1', 'Bearer t2']);
    expect(fetch.mock.calls[0][0]).toBe('https://api.example/api/whiteboard/b1/pages');
  });

  it('token 剛好過期：換新的再試一次；還是不行就回報', async () => {
    fetch.mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(200, [{ id: 'p' }]));
    expect(await api().pages()).toEqual([{ id: 'p' }]);
    expect(authorizations()).toEqual(['Bearer t1', 'Bearer t2']);
    fetch.mockImplementation(async () => reply(401, { message: '請重新登入' }));
    await expect(api().pages()).rejects.toMatchObject({ status: 401, message: '請重新登入', refused: false });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('太頻繁：照伺服器說的時間等一下再送，不當成失敗', async () => {
    fetch
      .mockResolvedValueOnce(reply(429, {}, { 'Retry-After': '7' }))
      .mockResolvedValueOnce(reply(429))
      .mockResolvedValueOnce(reply(200, { ok: 1 }));
    const saving = api().savePage('p1', [rect('a')]);
    await vi.advanceTimersByTimeAsync(6_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1 + 2_000);
    expect(await saving).toEqual({ ok: 1 });
  });

  it('伺服器不收的內容跟暫時的錯誤分得出來', async () => {
    for (const [status, refused] of [[400, true], [413, true], [404, false], [500, false]] as const) {
      fetch.mockResolvedValueOnce(reply(status, { message: 'x' }));
      await expect(api().saveThumbnail('p1', 'AAAA')).rejects.toMatchObject({ status, refused });
    }
  });

  it('分頁要關了：用手上的 token 送小份的改動；太大的瀏覽器不收，就不送', async () => {
    fetch.mockImplementation(async () => reply(200, []));
    const board = api();
    board.saveBeforeUnload('p1', [rect('a')]);
    expect(fetch).not.toHaveBeenCalled(); // 還沒拿過 token
    await board.pages();
    board.saveBeforeUnload('p1', [rect('a')]);
    expect(fetch).toHaveBeenLastCalledWith(
      'https://api.example/api/whiteboard/b1/pages/p1',
      expect.objectContaining({ method: 'PUT', keepalive: true }),
    );
    const calls = fetch.mock.calls.length;
    board.saveBeforeUnload('p1', [rect('a', { link: '字'.repeat(30_000) })]);
    expect(fetch).toHaveBeenCalledTimes(calls);
  });
});
