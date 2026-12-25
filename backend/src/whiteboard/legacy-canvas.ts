import { SceneElement } from './scene-element';

/**
 * 舊畫布（`whiteboards.data.canvasItems`）→ Excalidraw 元素。
 * 舊畫布的頁面已經移除，畫過的東西在第一次打開白板時轉成一頁，不會跟著不見。
 */

const STICKY_SIZE = 160;
const STICKY_PADDING = 8;
const LINE_HEIGHT = 1.35;
const FONT_NUNITO = 6;

const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** ARGB 整數 → 顏色與透明度。 */
function color(argb: unknown, fallback: number): { hex: string; opacity: number } {
  const value = num(argb, fallback) >>> 0;
  return {
    hex: `#${(value & 0xffffff).toString(16).padStart(6, '0')}`,
    opacity: Math.round(((value >>> 24) / 255) * 100),
  };
}

/** 第 n 個元素的順序鍵（fractional-indexing 的整數部分）：a0…az、b00…bzz、c000…。 */
export function orderKeyAt(n: number): string {
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let rest = n;
  for (let length = 1; ; length++) {
    const count = digits.length ** length;
    if (rest < count) {
      let key = '';
      for (let i = 0; i < length; i++) {
        key = digits[rest % digits.length] + key;
        rest = Math.floor(rest / digits.length);
      }
      return String.fromCharCode('a'.charCodeAt(0) + length - 1) + key;
    }
    rest -= count;
  }
}

/** 粗估字寬（中日韓文字一個字寬，其他約 0.55），只用來斷行與給選取框一個大小；使用者編輯時畫布會重新量。 */
const charWidth = (ch: string, fontSize: number) => (ch.charCodeAt(0) > 0x2e7f ? fontSize : fontSize * 0.55);
const lineWidth = (line: string, fontSize: number) => [...line].reduce((sum, ch) => sum + charWidth(ch, fontSize), 0);

function wrap(text: string, fontSize: number, maxWidth: number): string {
  return text
    .split('\n')
    .map((line) => {
      let out = '';
      let width = 0;
      for (const ch of line) {
        const w = charWidth(ch, fontSize);
        if (width + w > maxWidth && width > 0) {
          out += '\n';
          width = 0;
        }
        out += ch;
        width += w;
      }
      return out;
    })
    .join('\n');
}

export function convertLegacyCanvas(items: readonly unknown[]): SceneElement[] {
  const out: SceneElement[] = [];

  const push = (type: string, box: { x: number; y: number; width: number; height: number }, props: object): string => {
    const n = out.length;
    const id = `old-${n}`;
    out.push({
      id,
      type,
      ...box,
      angle: 0,
      strokeColor: '#1e1e1e',
      backgroundColor: 'transparent',
      fillStyle: 'solid',
      strokeWidth: 2,
      strokeStyle: 'solid',
      roughness: 0,
      opacity: 100,
      seed: n + 1,
      version: 1,
      versionNonce: n + 1,
      index: orderKeyAt(n),
      isDeleted: false,
      groupIds: [],
      frameId: null,
      roundness: null,
      boundElements: null,
      link: null,
      locked: false,
      ...props,
    });
    return id;
  };

  const pushText = (x: number, y: number, raw: string, fontSize: number, strokeColor: string, props: object) => {
    const lines = raw.split('\n');
    push(
      'text',
      {
        x,
        y,
        width: Math.max(...lines.map((line) => lineWidth(line, fontSize)), fontSize),
        height: lines.length * fontSize * LINE_HEIGHT,
      },
      {
        text: raw,
        originalText: raw,
        fontSize,
        fontFamily: FONT_NUNITO,
        textAlign: 'left',
        verticalAlign: 'top',
        containerId: null,
        autoResize: true,
        lineHeight: LINE_HEIGHT,
        strokeColor,
        ...props,
      },
    );
  };

  for (const raw of items) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Record<string, unknown>;
    const { hex, opacity } = color(item.color, 0xff000000);
    const strokeWidth = Math.max(0.5, num(item.strokeWidth, 2));
    const stroke = { strokeColor: hex, opacity, strokeWidth };

    switch (item.type) {
      case 'path': {
        const points = (Array.isArray(item.points) ? item.points : [])
          .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2)
          .map(([px, py]) => [num(px), num(py)]);
        if (points.length < 2) break;
        const xs = points.map((p) => p[0]);
        const ys = points.map((p) => p[1]);
        const min = (v: number[]) => v.reduce((a, b) => Math.min(a, b));
        const max = (v: number[]) => v.reduce((a, b) => Math.max(a, b));
        const [x0, y0] = points[0];
        push(
          'freedraw',
          { x: x0, y: y0, width: max(xs) - min(xs), height: max(ys) - min(ys) },
          {
            ...stroke,
            // 手繪線的粗細是 strokeWidth × 4.25，筆壓固定 0.5 就是等寬
            strokeWidth: strokeWidth / 4.25,
            points: points.map(([px, py]) => [px - x0, py - y0]),
            pressures: points.map(() => 0.5),
            simulatePressure: false,
            lastCommittedPoint: null,
          },
        );
        break;
      }
      case 'rect': {
        const w = num(item.w);
        const h = num(item.h);
        push(
          'rectangle',
          { x: num(item.x) + Math.min(w, 0), y: num(item.y) + Math.min(h, 0), width: Math.abs(w), height: Math.abs(h) },
          { ...stroke, backgroundColor: `${hex}14` },
        );
        break;
      }
      case 'circle': {
        const r = Math.abs(num(item.r));
        push(
          'ellipse',
          { x: num(item.cx) - r, y: num(item.cy) - r, width: r * 2, height: r * 2 },
          { ...stroke, backgroundColor: `${hex}14` },
        );
        break;
      }
      case 'line':
      case 'arrow': {
        const x = num(item.x1);
        const y = num(item.y1);
        const dx = num(item.x2) - x;
        const dy = num(item.y2) - y;
        push(
          item.type,
          { x, y, width: Math.abs(dx), height: Math.abs(dy) },
          {
            ...stroke,
            points: [
              [0, 0],
              [dx, dy],
            ],
            lastCommittedPoint: null,
            startBinding: null,
            endBinding: null,
            startArrowhead: null,
            endArrowhead: item.type === 'arrow' ? 'triangle' : null,
            ...(item.type === 'arrow' ? { elbowed: false } : {}),
          },
        );
        break;
      }
      case 'text':
        if (str(item.text)) {
          pushText(num(item.x), num(item.y), str(item.text), num(item.fontSize, 16), hex, { opacity });
        }
        break;
      case 'sticky': {
        const group = { groupIds: [`old-sticky-${out.length}`] };
        const background = color(item.bgColor, 0xfffff9c4);
        push(
          'rectangle',
          { x: num(item.x), y: num(item.y), width: STICKY_SIZE, height: STICKY_SIZE },
          { strokeColor: background.hex, backgroundColor: background.hex, roundness: { type: 3 }, ...group },
        );
        const text = str(item.text);
        if (text) {
          const wrapped = wrap(text, 14, STICKY_SIZE - STICKY_PADDING * 2);
          pushText(num(item.x) + STICKY_PADDING, num(item.y) + STICKY_PADDING, wrapped, 14, hex, {
            ...group,
            originalText: text,
            autoResize: false,
            width: STICKY_SIZE - STICKY_PADDING * 2,
          });
        }
        break;
      }
    }
  }
  return out;
}
