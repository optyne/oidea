import { MAX_ELEMENT_BYTES, SceneElement, isOrderKey, isSafeId, parseSceneElement, supersedes } from './scene-element';
import { MAX_SCENE_BYTES, Scene, TOMBSTONE_TTL_MS } from './scene';
import { rect } from './testing/elements';

const NOW = Date.UTC(2026, 11, 25);
const ids = (elements: SceneElement[]) => elements.map((e) => e.id);
const versions = (scene: Scene) =>
  scene.snapshot().map((e) => [e.id, e.version, e.versionNonce, e.isDeleted ?? false]);

/** 固定種子的亂數，失敗時可以重現。 */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}
function shuffle<T>(items: T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

describe('版本比較（跟 Excalidraw 的 reconcileElements 同一條規則）', () => {
  it('版本大的贏；一樣時 versionNonce 小的贏；完全相同不算新', () => {
    const at = (version: number, versionNonce: number) => ({ version, versionNonce });
    expect(supersedes(at(3, 9), at(2, 1))).toBe(true);
    expect(supersedes(at(2, 1), at(3, 9))).toBe(false);
    expect(supersedes(at(3, 1), at(3, 9))).toBe(true);
    expect(supersedes(at(3, 9), at(3, 1))).toBe(false);
    expect(supersedes(at(3, 1), at(3, 1))).toBe(false);
  });
});

describe('元素檢查', () => {
  const ok = (over: Record<string, unknown>) => parseSceneElement(rect('a', over)).ok;

  it('正常的元素全部收下，不認識的欄位原樣留著', () => {
    const line = rect('l', { type: 'line', points: [[0, 0], [10, 5.5]], startBinding: null, future: { x: 1 } });
    const parsed = parseSceneElement(line);
    expect(parsed.ok && parsed.element).toEqual(line);
    expect(ok({ type: 'text', text: '' })).toBe(true);
    expect(ok({ type: 'image', fileId: null, scale: [1, 1], crop: null })).toBe(true);
    expect(ok({ index: null })).toBe(true);
    expect(ok({ customData: { any: ['thing'] } })).toBe(true);
  });

  it.each([
    ['缺 id', { id: undefined }],
    ['id 不是字串', { id: 5 }],
    ['id 太長', { id: 'x'.repeat(129) }],
    ['id 有控制字元', { id: 'a\u0000b' }],
    ['版本不是數字', { version: '3' }],
    ['版本是小數', { version: 1.5 }],
    ['版本大到別人再也蓋不過', { version: Number.MAX_SAFE_INTEGER }],
    ['缺 versionNonce', { versionNonce: undefined }],
    ['座標是 null（NaN 轉成文字後的樣子）', { x: null }],
    ['不認識的種類', { type: 'selection' }],
    ['線沒有點', { type: 'line' }],
    ['點不是座標', { type: 'freedraw', points: [[0, 0], 'x'] }],
    ['文字不是字串', { type: 'text', text: { a: 1 } }],
    ['文字元素沒有文字', { type: 'text' }],
    ['groupIds 不是陣列', { groupIds: 'g' }],
    ['boundElements 缺 id', { boundElements: [{ type: 'arrow' }] }],
    ['index 不合規則', { index: '~~' }],
    ['index 結尾是 0', { index: 'a10' }],
    ['isDeleted 不是布林', { isDeleted: 'yes' }],
    ['fileId 是 __proto__', { type: 'image', fileId: '__proto__' }],
  ])('擋下：%s', (_label, over) => {
    expect(ok(over)).toBe(false);
  });

  it.each(['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty'])('id 不可以是 %s', (id) => {
    expect(isSafeId(id)).toBe(false);
    expect(ok({ id })).toBe(false);
  });

  it('夾帶 __proto__ 欄位、巢狀過深、不是物件的都擋下', () => {
    const evil = JSON.parse(JSON.stringify(rect('a')).replace('{', '{"__proto__":{"polluted":true},'));
    expect(parseSceneElement(evil).ok).toBe(false);
    let deep: unknown = 1;
    for (let i = 0; i < 50_000; i++) deep = [deep];
    expect(ok({ customData: { deep } })).toBe(false);
    for (const raw of [null, undefined, 5, 'x', [], [rect('a')]]) expect(parseSceneElement(raw).ok).toBe(false);
  });

  it('超過單一元素上限 → too_large', () => {
    const parsed = parseSceneElement(rect('a', { customData: { big: 'x'.repeat(MAX_ELEMENT_BYTES) } }));
    expect(parsed).toEqual({ ok: false, reason: 'too_large' });
  });

  it('前後順序的鍵', () => {
    for (const key of ['a0', 'a1', 'Zz', 'a1V', 'b00', 'a0G5']) expect(isOrderKey(key)).toBe(true);
    for (const key of ['', '1', 'b0', 'a10', 'a!', `A${'0'.repeat(26)}`]) expect(isOrderKey(key)).toBe(false);
  });
});

describe('Scene.merge', () => {
  it('新的收下、舊的退回伺服器的版本、重複的不算', () => {
    const scene = new Scene();
    expect(ids(scene.merge([rect('a', { version: 2, versionNonce: 50 })], NOW).accepted)).toEqual(['a']);

    const repeat = scene.merge([rect('a', { version: 2, versionNonce: 50 })], NOW);
    expect(repeat).toEqual({ accepted: [], newer: [], refused: [] });

    const stale = scene.merge([rect('a', { version: 1 }), rect('b')], NOW);
    expect(ids(stale.accepted)).toEqual(['b']);
    expect(stale.newer.map((e) => [e.id, e.version])).toEqual([['a', 2]]);
  });

  it('三個人各送很多批，順序打亂、重複送，結果都一樣', () => {
    const random = seeded(7);
    const updates: SceneElement[] = [];
    for (let person = 0; person < 3; person++) {
      for (let i = 0; i < 120; i++) {
        const id = `el-${Math.floor(random() * 25)}`;
        updates.push(
          rect(id, {
            version: 1 + Math.floor(random() * 12),
            versionNonce: Math.floor(random() * 2 ** 31),
            isDeleted: random() < 0.25,
            x: person * 1000 + i,
          }),
        );
      }
    }
    const run = (list: SceneElement[]) => {
      const scene = new Scene();
      for (let i = 0; i < list.length; ) {
        const batch = 1 + Math.floor(random() * 9);
        scene.merge(list.slice(i, i + batch), NOW);
        i += batch;
      }
      return scene.snapshot();
    };
    const expected = run(updates);
    expect(expected.length).toBeGreaterThan(15);
    for (let round = 0; round < 8; round++) {
      expect(run(shuffle([...updates, ...shuffle(updates, random).slice(0, 150)], random))).toEqual(expected);
    }
  });

  it('一批裡有壞的，只擋壞的，好的照收', () => {
    const scene = new Scene();
    const result = scene.merge([rect('good'), { id: 'bad' }, null, rect('__proto__'), rect('also-good')], NOW);
    expect(ids(result.accepted).sort()).toEqual(['also-good', 'good']);
    expect(result.refused).toEqual([
      { id: 'bad', reason: 'invalid' },
      { id: null, reason: 'invalid' },
      { id: null, reason: 'invalid' },
    ]);
    expect(scene.size).toBe(2);
  });

  it('整頁有上限；滿了以後還是可以刪東西', () => {
    const scene = new Scene();
    const big = 'x'.repeat(MAX_ELEMENT_BYTES - 1000);
    const fill = [0, 1, 2, 3].map((i) => rect(`big-${i}`, { customData: { big } }));
    expect(scene.merge(fill, NOW).accepted).toHaveLength(4);
    expect(scene.bytes).toBeLessThanOrEqual(MAX_SCENE_BYTES);

    const over = scene.merge([rect('one-more', { customData: { big } })], NOW);
    expect(over.refused).toEqual([{ id: 'one-more', reason: 'page_full' }]);
    expect(scene.get('one-more')).toBeUndefined();

    const removal = scene.merge([rect('big-0', { version: 2, isDeleted: true })], NOW);
    expect(ids(removal.accepted)).toEqual(['big-0']);
    expect(scene.merge([rect('one-more', { customData: { big } })], NOW).accepted).toHaveLength(1);
  });
});

describe('刪除標記', () => {
  it('24 小時內留著，帶舊版本回來的人不會讓它復活；過了才清掉', () => {
    const scene = new Scene();
    scene.merge([rect('a', { version: 3 }), rect('keep')], NOW);
    scene.merge([rect('a', { version: 4, isDeleted: true })], NOW);

    expect(scene.purge(NOW + TOMBSTONE_TTL_MS - 1)).toBe(0);
    const back = scene.merge([rect('a', { version: 3 })], NOW + TOMBSTONE_TTL_MS - 1);
    expect(back.accepted).toEqual([]);
    expect(back.newer).toEqual([expect.objectContaining({ id: 'a', version: 4, isDeleted: true })]);

    const before = scene.bytes;
    expect(scene.purge(NOW + TOMBSTONE_TTL_MS)).toBe(1);
    expect(ids(scene.snapshot())).toEqual(['keep']);
    expect(scene.bytes).toBeLessThan(before);
  });

  it('時間以伺服器收到為準，寫進資料庫再讀回來不會重新起算；復原刪除就取消', () => {
    const scene = new Scene();
    scene.merge([rect('a', { version: 2, isDeleted: true, updated: 1 }), rect('b', { version: 2, isDeleted: true })], NOW);
    scene.merge([rect('b', { version: 3, isDeleted: false })], NOW + 1000);
    const reloaded = Scene.parse(scene.serialize(), NOW + 5 * 3600_000);
    expect(reloaded.purge(NOW + TOMBSTONE_TTL_MS)).toBe(1);
    expect(ids(reloaded.snapshot())).toEqual(['b']);
  });
});

describe('存進資料庫的格式', () => {
  it('寫出去再讀回來完全一樣，依前後順序', () => {
    const scene = new Scene();
    scene.merge([rect('c', { index: 'a2' }), rect('a', { index: 'a1' }), rect('b', { index: 'a1' }), rect('z', { index: null })], NOW);
    expect(ids(scene.snapshot())).toEqual(['a', 'b', 'c', 'z']);
    const back = Scene.parse(scene.serialize(), NOW);
    expect(back.snapshot()).toEqual(scene.snapshot());
    expect(versions(back)).toEqual(versions(scene));
    expect(back.bytes).toBe(scene.bytes);
  });

  it('空的頁、舊版存的場景（沒有刪除標記）都讀得進來', () => {
    expect(Scene.parse(null, NOW).size).toBe(0);
    expect(Scene.parse(new Uint8Array(), NOW).size).toBe(0);
    const old = Buffer.from(JSON.stringify({ type: 'excalidraw', version: 2, elements: [rect('a')] }));
    expect(ids(Scene.parse(old, NOW).snapshot())).toEqual(['a']);
  });

  it('看不懂的內容要丟例外，不能當成空白頁（不然下一次存檔會蓋掉）', () => {
    for (const text of ['not json', '{}', '{"elements":{}}', 'null']) {
      expect(() => Scene.parse(Buffer.from(text), NOW)).toThrow();
    }
  });

  it('資料庫裡個別壞掉的元素：不送給畫布，但寫回時還在', () => {
    const broken = { id: 'x', type: 'mystery', version: 1 };
    const raw = Buffer.from(JSON.stringify({ elements: [rect('a'), broken] }));
    const scene = Scene.parse(raw, NOW);
    expect(ids(scene.snapshot())).toEqual(['a']);
    scene.merge([rect('b')], NOW);
    const again = Scene.parse(scene.serialize(), NOW);
    expect(ids(again.snapshot()).sort()).toEqual(['a', 'b']);
    expect(JSON.parse(again.serialize().toString()).unreadable).toEqual([broken]);
  });
});
