import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { transact } from '../device_store';
import { Outbox } from '../outbox';
import { rect } from '../testing/elements';

const ids = (elements: { id: string }[]) => elements.map((el) => el.id).sort();
const count = () => transact<number>('elements', 'readonly', (store) => store.count());

describe('Outbox（還沒送到的改動在這台裝置留一份）', () => {
  beforeEach(async () => {
    await transact('elements', 'readwrite', (store) => void store.clear());
  });

  it('離線時關掉，下次打開同一頁拿得回來；送到之後就清掉', async () => {
    const before = new Outbox('u1', 'p1');
    before.track([rect('a'), rect('b', { version: 3 })]);
    await before.write();

    const after = new Outbox('u1', 'p1');
    const restored = await after.load();
    expect(ids(restored)).toEqual(['a', 'b']);
    after.track(restored);
    await after.write();
    after.track(restored.filter((el) => el.id === 'b'));
    await after.write();
    expect(ids(await new Outbox('u1', 'p1').load())).toEqual(['b']);
    after.track([]);
    await after.write();
    expect(await count()).toBe(0);
  });

  it('別的帳號、別的頁看不到', async () => {
    const outbox = new Outbox('u1', 'p1');
    outbox.track([rect('secret')]);
    await outbox.write();
    expect(await new Outbox('u2', 'p1').load()).toEqual([]);
    expect(await new Outbox('u1', 'p2').load()).toEqual([]);
    expect(await new Outbox('u', 'p1').load()).toEqual([]);
  });

  it('同一個人開兩個分頁：互不覆蓋，重新打開時同一個元素拿比較新的', async () => {
    const one = new Outbox('u1', 'p1');
    const two = new Outbox('u1', 'p1');
    one.track([rect('only-one'), rect('both', { version: 2, x: 2 })]);
    two.track([rect('only-two'), rect('both', { version: 5, x: 5 })]);
    await Promise.all([one.write(), two.write()]);
    // 其中一個分頁送完了，不影響另一個還沒送的
    one.track([]);
    await one.write();
    const restored = await new Outbox('u1', 'p1').load();
    expect(ids(restored)).toEqual(['both', 'only-two']);
    expect(restored.find((el) => el.id === 'both')!.x).toBe(5);
  });

  it('改一下就更新裝置上的那一份，不會越積越多', async () => {
    const outbox = new Outbox('u1', 'p1');
    for (let version = 1; version <= 5; version++) {
      outbox.track([rect('a', { version, x: version })]);
      await outbox.write();
    }
    expect(await count()).toBe(1);
    expect((await new Outbox('u1', 'p1').load())[0].x).toBe(5);
  });

  it('很快就送到的不寫進裝置；一直沒送到才寫', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const outbox = new Outbox('u1', 'p1');
      outbox.track([rect('quick')]);
      vi.advanceTimersByTime(500);
      outbox.track([]);
      vi.advanceTimersByTime(5_000);
      outbox.track([rect('stuck')]);
      vi.advanceTimersByTime(999);
      expect(await count()).toBe(0);
      vi.advanceTimersByTime(1);
      expect(await count()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('裝置的資料庫不能用時照樣可以畫', async () => {
    const outbox = new Outbox('u1', 'p1');
    const broken = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => {
      throw new Error('quota');
    });
    try {
      expect(await outbox.load()).toEqual([]);
      outbox.track([rect('a')]);
      await expect(outbox.write()).resolves.toBeUndefined();
    } finally {
      broken.mockRestore();
    }
  });
});
