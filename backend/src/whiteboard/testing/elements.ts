import { SceneElement } from '../scene-element';

/** 測試用的畫布元素：一個最小但合格的矩形，`over` 蓋掉任何欄位。 */
export function rect(id: string, over: Record<string, unknown> = {}): SceneElement {
  return {
    id,
    type: 'rectangle',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    version: 1,
    versionNonce: 1,
    index: 'a1',
    isDeleted: false,
    groupIds: [],
    boundElements: null,
    ...over,
  };
}
