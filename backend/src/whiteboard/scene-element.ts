/**
 * 畫布元素（Excalidraw 0.18 的格式）的檢查與版本比較。
 *
 * 後端只解讀 id、版本、刪除標記；其他欄位原樣保存、原樣轉給別人。
 * 但轉出去之前要先確定型別是對的：`points` 不是陣列、`index` 不合規則這種資料，
 * 會讓所有正在看這一頁的人整個畫布壞掉。
 */
export interface SceneElement {
  id: string;
  type: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
  index?: string | null;
  [key: string]: unknown;
}

/** 單一元素的上限（JSON 位元組）。一筆很長的手繪線大約 1 MB。 */
export const MAX_ELEMENT_BYTES = 4 * 1024 * 1024;

/**
 * 跟 Excalidraw 的 `reconcileElements` 同一條規則：版本大的贏；版本一樣時 `versionNonce` 小的贏。
 * 兩邊完全相同（重複送）回 false。
 */
export function supersedes(
  incoming: Pick<SceneElement, 'version' | 'versionNonce'>,
  current: Pick<SceneElement, 'version' | 'versionNonce'>,
): boolean {
  if (incoming.version !== current.version) return incoming.version > current.version;
  return incoming.versionNonce < current.versionNonce;
}

/**
 * 可以當 id 用的字串。`__proto__`、`constructor`、`toString` 這類名字不行：
 * 畫布端用一般物件以 id 當鍵（例如選取狀態、圖片檔），會動到物件的原型。
 */
export function isSafeId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    value !== 'prototype' &&
    !(value in Object.prototype) &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

/** 前後順序的鍵（fractional-indexing 的 validateOrderKey）。不合規則的鍵會讓畫布端排序時丟例外。 */
export function isOrderKey(key: string): boolean {
  if (key.length > 1024 || !/^[0-9A-Za-z]+$/.test(key)) return false;
  const head = key[0];
  let integerLength: number;
  if (head >= 'a' && head <= 'z') integerLength = head.charCodeAt(0) - 'a'.charCodeAt(0) + 2;
  else if (head >= 'A' && head <= 'Z') integerLength = 'Z'.charCodeAt(0) - head.charCodeAt(0) + 2;
  else return false;
  if (key.length < integerLength || key === `A${'0'.repeat(26)}`) return false;
  return key.length === integerLength || !key.endsWith('0');
}

type Check = (value: unknown) => boolean;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber: Check = (v) => typeof v === 'number' && Number.isFinite(v);
const isCoordinate: Check = (v) => isNumber(v) && Math.abs(v as number) <= 1e9;
const isString: Check = (v) => typeof v === 'string';
const isBoolean: Check = (v) => typeof v === 'boolean';
const isPoint: Check = (v) => Array.isArray(v) && v.length >= 2 && isCoordinate(v[0]) && isCoordinate(v[1]);
const isVersion: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 2 ** 40;
const isNonce: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0;
const nullable = (check: Check): Check => (v) => v === null || check(v);
const listOf = (check: Check): Check => (v) => Array.isArray(v) && v.every(check);
const shape = (fields: Record<string, Check>): Check => (v) =>
  isPlainObject(v) && Object.entries(fields).every(([key, check]) => check(v[key]));
const optional = (check: Check): Check => (v) => v == null || check(v);

const isBinding = shape({ elementId: isSafeId, fixedPoint: optional(isPoint) });

/** 每種元素都要有的欄位。 */
const REQUIRED = new Map<string, Check>([
  ['id', isSafeId],
  ['version', isVersion],
  ['versionNonce', isNonce],
  ['x', isCoordinate],
  ['y', isCoordinate],
  ['width', isCoordinate],
  ['height', isCoordinate],
]);

/** 有給就要型別正確；沒給的由畫布端補預設值。不在清單裡的欄位不檢查（之後的版本可能會加）。 */
const CHECKED = new Map<string, Check>([
  ['isDeleted', isBoolean],
  ['index', nullable((v) => typeof v === 'string' && isOrderKey(v))],
  ['angle', isNumber],
  ['strokeColor', isString],
  ['backgroundColor', isString],
  ['fillStyle', isString],
  ['strokeWidth', isNumber],
  ['strokeStyle', isString],
  ['roundness', nullable(shape({ type: isNumber }))],
  ['roughness', isNumber],
  ['opacity', isNumber],
  ['seed', isNumber],
  ['updated', isNumber],
  ['groupIds', listOf(isSafeId)],
  ['frameId', nullable(isSafeId)],
  ['boundElements', nullable(listOf(shape({ id: isSafeId, type: isString })))],
  ['link', nullable(isString)],
  ['locked', isBoolean],
  ['customData', nullable(isPlainObject)],
  // 文字
  ['text', isString],
  ['originalText', isString],
  ['fontSize', isNumber],
  ['fontFamily', isNumber],
  ['textAlign', isString],
  ['verticalAlign', isString],
  ['containerId', nullable(isSafeId)],
  ['autoResize', isBoolean],
  ['lineHeight', isNumber],
  // 線、箭頭、手繪
  ['points', listOf(isPoint)],
  ['pressures', listOf(isNumber)],
  ['simulatePressure', isBoolean],
  ['lastCommittedPoint', nullable(isPoint)],
  ['startBinding', nullable(isBinding)],
  ['endBinding', nullable(isBinding)],
  ['startArrowhead', nullable(isString)],
  ['endArrowhead', nullable(isString)],
  ['elbowed', isBoolean],
  ['fixedSegments', nullable(listOf(shape({ start: isPoint, end: isPoint, index: isNumber })))],
  ['startIsSpecial', nullable(isBoolean)],
  ['endIsSpecial', nullable(isBoolean)],
  // 圖片
  ['fileId', nullable(isSafeId)],
  ['status', isString],
  ['scale', isPoint],
  ['crop', nullable((v) => isPlainObject(v) && Object.values(v).every(isNumber))],
  // 框架
  ['name', nullable(isString)],
]);

/** 元素種類 → 這種元素一定要有的欄位。 */
const TYPES = new Map<unknown, string[]>([
  ['rectangle', []],
  ['diamond', []],
  ['ellipse', []],
  ['arrow', ['points']],
  ['line', ['points']],
  ['freedraw', ['points']],
  ['text', ['text']],
  ['image', []],
  ['frame', []],
  ['magicframe', []],
  ['iframe', []],
  ['embeddable', []],
]);

export type RefusedReason = 'invalid' | 'too_large' | 'page_full';

export type ParsedElement =
  | { ok: true; element: SceneElement; bytes: number }
  | { ok: false; reason: RefusedReason };

const INVALID: ParsedElement = { ok: false, reason: 'invalid' };

/** 檢查一個外面來的元素；合格才回元素本身與它的大小。 */
export function parseSceneElement(raw: unknown): ParsedElement {
  if (!isPlainObject(raw)) return INVALID;
  for (const [key, value] of Object.entries(raw)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return INVALID;
    const check = CHECKED.get(key);
    if (check && value !== undefined && !check(value)) return INVALID;
  }
  for (const [key, check] of REQUIRED) {
    if (!check(raw[key])) return INVALID;
  }
  const needed = TYPES.get(raw.type);
  if (!needed || needed.some((key) => raw[key] === undefined)) return INVALID;

  let bytes: number;
  try {
    bytes = Buffer.byteLength(JSON.stringify(raw));
  } catch {
    return INVALID; // 巢狀太深，無法轉成文字
  }
  if (bytes > MAX_ELEMENT_BYTES) return { ok: false, reason: 'too_large' };
  return { ok: true, element: raw as SceneElement, bytes };
}

/** 依前後順序排：`index` 小的在下面；相同時依 id（跟 Excalidraw 的 orderByFractionalIndex 一致）；沒有 `index` 的放最後。 */
export function byOrder(a: SceneElement, b: SceneElement): number {
  if (a.index && b.index) {
    if (a.index !== b.index) return a.index < b.index ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }
  return a.index ? -1 : b.index ? 1 : 0;
}
