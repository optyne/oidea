import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThumbnailKeeper } from '../thumbnail';

describe('ThumbnailKeeper（什麼時候更新縮圖）', () => {
  const update = vi.fn<() => Promise<unknown>>();
  let keeper: ThumbnailKeeper;
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    update.mockReset().mockResolvedValue(undefined);
    keeper = new ThumbnailKeeper(update);
  });
  afterEach(() => {
    keeper.dispose();
    vi.useRealTimers();
  });

  it('停手一下才更新；一直在改也不會太密', async () => {
    for (let i = 0; i < 10; i++) {
      keeper.changed();
      await wait(500);
    }
    expect(update).not.toHaveBeenCalled();
    await wait(1_500);
    expect(update).toHaveBeenCalledTimes(1);
    keeper.changed();
    await wait(1_500);
    expect(update).toHaveBeenCalledTimes(1);
    await wait(8_000);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('離開時馬上更新；沒改過就不用', async () => {
    await keeper.flush();
    expect(update).not.toHaveBeenCalled();
    keeper.changed();
    await keeper.flush();
    expect(update).toHaveBeenCalledTimes(1);
    await wait(60_000);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('更新失敗，離開時再試一次', async () => {
    update.mockRejectedValueOnce(new Error('offline'));
    keeper.changed();
    await wait(1_500);
    await keeper.flush();
    expect(update).toHaveBeenCalledTimes(2);
  });
});
