import { CaptureUpdateAction, Excalidraw } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { type Root, createRoot } from 'react-dom/client';
import { afterEach, vi } from 'vitest';
import type { Element } from '../elements';

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) root.unmount();
});

/** 畫面上的一個 React 元件；測試結束自動拿掉。 */
export function render(node: React.ReactNode): HTMLElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  root.render(node);
  return container;
}

/** 第一次載入 Excalidraw 要好幾秒。 */
export const MOUNT_TIMEOUT_MS = 60_000;

/** 真的 Excalidraw（沒有像素，其他都是真的）。 */
export class RealCanvas {
  private constructor(
    readonly api: ExcalidrawImperativeAPI,
    private readonly container: HTMLElement,
  ) {}

  static async mount(onChange: () => void = () => {}): Promise<RealCanvas> {
    let api: ExcalidrawImperativeAPI | undefined;
    const ready = vi.fn();
    const container = render(
      <Excalidraw
        excalidrawAPI={(value) => (api = value)}
        onChange={() => {
          ready();
          onChange();
        }}
      />,
    );
    await vi.waitFor(() => {
      if (ready.mock.calls.length === 0) throw new Error('Excalidraw is not ready');
    }, MOUNT_TIMEOUT_MS);
    return new RealCanvas(api!, container);
  }

  /** 使用者自己做的一個動作（會進復原紀錄）。 */
  act(edit: (elements: readonly Element[]) => Element[]): void {
    this.api.updateScene({
      elements: edit(this.api.getSceneElementsIncludingDeleted() as readonly Element[]),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }

  undo(): void {
    this.press({ key: 'z', code: 'KeyZ', ctrlKey: true });
  }

  redo(): void {
    this.press({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
  }

  get(id: string): Element | undefined {
    return this.api.getSceneElements().find((el) => el.id === id) as Element | undefined;
  }

  visible(): string[] {
    return this.api.getSceneElements().map((el) => el.id);
  }

  private press(init: KeyboardEventInit): void {
    this.container
      .querySelector('.excalidraw')!
      .dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
  }
}
