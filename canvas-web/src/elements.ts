import { isInvisiblySmallElement } from '@excalidraw/excalidraw';
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types';

export type Element = OrderedExcalidrawElement;

/** 一個元素的版本。id 相同時，兩個版本一樣就是同一份內容。 */
export interface Stamp {
  version: number;
  versionNonce: number;
}

export const stampOf = ({ version, versionNonce }: Stamp): Stamp => ({ version, versionNonce });

export const sameStamp = (a: Stamp | null | undefined, b: Stamp | null | undefined): boolean =>
  !!a && !!b && a.version === b.version && a.versionNonce === b.versionNonce;

/**
 * 版本大的贏；版本一樣時 `versionNonce` 小的贏。
 * 後端（backend/src/whiteboard/scene-element.ts）與 Excalidraw 的 `reconcileElements` 都是同一條規則。
 */
export const supersedes = (incoming: Stamp, current: Stamp): boolean =>
  incoming.version !== current.version
    ? incoming.version > current.version
    : incoming.versionNonce < current.versionNonce;

/**
 * 可以送給別人的元素。還看不見的（剛按下滑鼠、還沒拉出大小）與一個字都還沒打的文字框先不送：
 * 別人的 Excalidraw 收到空文字框會直接標成刪除，反過來把正在打字的人的文字框刪掉。
 */
export const isSendable = (element: Element): boolean =>
  element.isDeleted || !(isInvisiblySmallElement(element) || (element.type === 'text' && element.text === ''));

/** 依前後順序排：`index` 小的在下面，相同時依 id（與 Excalidraw 的 orderByFractionalIndex 相同）。 */
export function byOrder(a: Element, b: Element): number {
  if (a.index && b.index) {
    if (a.index !== b.index) return a.index < b.index ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  return a.index ? -1 : b.index ? 1 : 0;
}

/** 新的隨機版本號（與 Excalidraw 的 randomInteger 範圍相同）。 */
export const randomNonce = (): number => Math.floor(Math.random() * 2 ** 31);
