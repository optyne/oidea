import { convertLegacyCanvas, orderKeyAt } from './legacy-canvas';
import { isOrderKey, parseSceneElement } from './scene-element';

describe('舊畫布 → Excalidraw 元素', () => {
  const base = { id: 'x', color: 0xff1e88e5, strokeWidth: 3 };

  it('每一種舊元素都轉得過來，而且通過後端自己的檢查', () => {
    const out = convertLegacyCanvas([
      { ...base, type: 'path', points: [[10, 10], [15, 20], [8, 30]] },
      { ...base, type: 'rect', x: 1, y: 2, w: 30, h: 40 },
      { ...base, type: 'circle', cx: 50, cy: 60, r: 10 },
      { ...base, type: 'line', x1: 0, y1: 0, x2: -30, y2: 40 },
      { ...base, type: 'arrow', x1: 5, y1: 5, x2: 25, y2: 5 },
      { ...base, type: 'text', x: 7, y: 8, text: '標題\n第二行', fontSize: 20 },
      { ...base, type: 'sticky', x: 100, y: 100, text: '便利貼', bgColor: 0xffc8e6c9 },
    ]);
    expect(out.map((el) => el.type)).toEqual([
      'freedraw',
      'rectangle',
      'ellipse',
      'line',
      'arrow',
      'text',
      'rectangle',
      'text',
    ]);
    for (const el of out) expect(parseSceneElement(el)).toMatchObject({ ok: true });
    expect(new Set(out.map((el) => el.id)).size).toBe(out.length); // 舊的 id 會重複，新的不會
    expect([...out].sort((a, b) => (a.index! < b.index! ? -1 : 1))).toEqual(out); // 前後順序不變
  });

  it('位置與顏色照舊：點改成相對座標、反方向拉的矩形轉正、半透明保留', () => {
    const [path, rect, circle] = convertLegacyCanvas([
      { ...base, type: 'path', points: [[10, 10], [15, 20], [8, 30]] },
      { ...base, type: 'rect', x: 100, y: 100, w: -30, h: -40, color: 0x80ff0000 },
      { ...base, type: 'circle', cx: 50, cy: 60, r: 10 },
    ]);
    expect(path).toMatchObject({ x: 10, y: 10, width: 7, height: 20, strokeColor: '#1e88e5' });
    expect(path.points).toEqual([[0, 0], [5, 10], [-2, 20]]);
    expect(rect).toMatchObject({ x: 70, y: 60, width: 30, height: 40, strokeColor: '#ff0000', opacity: 50 });
    expect(circle).toMatchObject({ x: 40, y: 50, width: 20, height: 20 });
  });

  it('便利貼的底色與文字是一組，長文字會斷行，原文保留', () => {
    const text = '這是一張很長的便利貼'.repeat(3);
    const [note, label] = convertLegacyCanvas([
      { ...base, type: 'sticky', x: 100, y: 200, text, bgColor: 0xffc8e6c9 },
    ]);
    expect(note).toMatchObject({ x: 100, y: 200, width: 160, height: 160, backgroundColor: '#c8e6c9' });
    expect(label.groupIds).toEqual(note.groupIds);
    expect(label.originalText).toBe(text);
    expect((label.text as string).split('\n').length).toBeGreaterThan(1);
    expect((label.text as string).replace(/\n/g, '')).toBe(text);
  });

  it('壞掉、空的項目略過，不影響其他的', () => {
    const out = convertLegacyCanvas([
      null,
      'x',
      { type: 'unknown' },
      { ...base, type: 'path', points: [[1, 1]] },
      { ...base, type: 'path' },
      { ...base, type: 'text', x: 0, y: 0, text: '' },
      { ...base, type: 'rect', x: 'bad', y: null, w: 10, h: 10 },
    ]);
    expect(out).toHaveLength(1);
    expect(parseSceneElement(out[0])).toMatchObject({ ok: true });
  });

  it('很多元素時順序鍵仍然合規則而且遞增', () => {
    const keys = Array.from({ length: 5000 }, (_, i) => orderKeyAt(i));
    expect(keys.slice(0, 2)).toEqual(['a0', 'a1']);
    expect(keys[62]).toBe('b00');
    for (let i = 0; i < keys.length; i++) {
      expect(isOrderKey(keys[i])).toBe(true);
      if (i > 0) expect(keys[i] > keys[i - 1]).toBe(true);
    }
  });
});
