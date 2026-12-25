import { newElementWith } from '@excalidraw/excalidraw';
import { describe, expect, it, vi } from 'vitest';
import { excalidrawCanvas } from '../canvas';
import type { Element } from '../elements';
import { PageSync, type PushResult } from '../page_sync';
import { rect } from '../testing/elements';
import { MOUNT_TIMEOUT_MS, RealCanvas } from '../testing/mount';

const with_ = (id: string, fields: Partial<Element>) => (elements: readonly Element[]) =>
  elements.map((el) => (el.id === id ? (newElementWith(el, fields) as Element) : el));

describe('復原只影響自己的（真的 Excalidraw）', () => {
  const open = async () => {
    let sync: PageSync | undefined;
    const canvas = await RealCanvas.mount(() => sync?.changed());
    const sent: Element[][] = [];
    sync = new PageSync({
      canvas: excalidrawCanvas(canvas.api),
      push: async (elements): Promise<PushResult> => {
        sent.push(elements);
        return {};
      },
      onUnsent: () => undefined,
      onState: () => undefined,
    });
    sync.connected([]);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
    return { canvas, sync, sent, settle };
  };

  it(
    '別人畫的、改的不進自己的復原紀錄，也不會被自己再送一次',
    async () => {
      const { canvas, sync, sent, settle } = await open();
      sync.receive([rect('theirs', { index: 'a0' })]);
      await settle();
      expect(canvas.visible()).toEqual(['theirs']);
      canvas.undo(); // 自己什麼都還沒做，沒有東西可以復原
      await settle();
      expect(canvas.visible()).toEqual(['theirs']);
      expect(sent).toEqual([]);

      canvas.act((elements) => [...elements, rect('mine')]);
      await settle();
      expect(sent.map((batch) => batch.map((el) => el.id))).toEqual([['mine']]);
      sync.receive([
        rect('theirs', { index: 'a0', version: 5, x: 500 }),
        rect('theirs-too', { index: 'a5' }),
      ]);
      await settle();
      canvas.undo();
      await settle();
      expect(canvas.visible()).toEqual(['theirs', 'theirs-too']);
      expect(canvas.get('theirs')!.x).toBe(500);
      canvas.redo();
      await settle();
      expect(canvas.visible().sort()).toEqual(['mine', 'theirs', 'theirs-too']);
      // 復原與重做自己的也要送出去，但從頭到尾沒有送過別人的
      expect(new Set(sent.flat().map((el) => el.id))).toEqual(new Set(['mine']));
      expect(sent[sent.length - 1][0].isDeleted).toBe(false);
    },
    MOUNT_TIMEOUT_MS,
  );

  it(
    '兩個人改同一個東西：自己復原移動，別人改的顏色留著',
    async () => {
      const { canvas, sync, sent, settle } = await open();
      sync.receive([rect('shared', { index: 'a0' })]);
      await settle();
      canvas.act(with_('shared', { x: 300 }));
      await settle();
      const [moved] = sent[0];
      sync.receive([{ ...moved, strokeColor: '#e03131', version: moved.version + 1 }]);
      await settle();
      expect(canvas.get('shared')).toMatchObject({ x: 300, strokeColor: '#e03131' });
      canvas.undo();
      await vi.waitFor(() => expect(canvas.get('shared')).toMatchObject({ x: 0, strokeColor: '#e03131' }));
    },
    MOUNT_TIMEOUT_MS,
  );
});
