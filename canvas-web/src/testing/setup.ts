/**
 * 讓真的 Excalidraw 可以在 jsdom 裡掛起來：補上 jsdom 沒有的瀏覽器功能。
 * 畫出來的像素不測（那要用真的瀏覽器），這裡只要元素、版本、復原紀錄是真的。
 */
import { afterEach } from 'vitest';

const context2d = () =>
  new Proxy(
    { canvas: document.createElement('canvas') } as Record<string | symbol, unknown>,
    {
      get(target, key) {
        if (key in target) return target[key];
        if (key === 'measureText') return (text: string) => ({ width: text.length * 10 });
        if (key === 'getImageData' || key === 'createImageData') {
          return (_x: number, _y: number, w = 1, h = 1) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
        }
        return () => ({ addColorStop: () => undefined });
      },
      set(target, key, value) {
        target[key] = value;
        return true;
      },
    },
  );

HTMLCanvasElement.prototype.getContext = function getContext() {
  return context2d();
} as unknown as typeof HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.toBlob = (done) => done(new Blob(['png'], { type: 'image/png' }));

class FakeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}

class FakeFontFace {
  status = 'loaded';
  constructor(
    readonly family: string,
    readonly source: string,
  ) {}
  async load() {
    return this;
  }
}

const fontSet = {
  add: () => undefined,
  delete: () => true,
  has: () => true,
  check: () => true,
  load: async () => [],
  ready: Promise.resolve(),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  forEach: () => undefined,
};

Object.assign(globalThis, {
  ResizeObserver: FakeObserver,
  IntersectionObserver: FakeObserver,
  FontFace: FakeFontFace,
  Path2D: class {
    addPath() {}
    moveTo() {}
    lineTo() {}
  },
});
Object.defineProperty(document, 'fonts', { value: fontSet, configurable: true });
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  addListener: () => undefined,
  removeListener: () => undefined,
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

afterEach(() => {
  document.body.innerHTML = '';
});
