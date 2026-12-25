import { CaptureUpdateAction, bumpVersion, reconcileElements, restoreElements } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { type Element, byOrder, isSendable } from './elements';

/** 同步引擎需要畫布做的事。 */
export interface Canvas {
  /** 畫布上的全部元素，含刪除標記。 */
  elements(): readonly Element[];
  /** 正在打字、縮放、畫到一半的元素：這段時間不換成別人的版本。 */
  editing(): ReadonlySet<string>;
  /** 把別人的版本合進畫布。不進自己的復原紀錄。 */
  merge(remote: readonly Element[]): void;
  /** 把畫布上這個元素的版本提到 `above` 之後，讓它蓋過伺服器上較新的版本。 */
  raise(element: Element, above: number): void;
}

/**
 * 伺服器的元素 → 可以放進畫布的元素（補上缺的欄位、修正舊格式）。
 *
 * `restoreElements` 會丟掉看不見的小元素，連刪除標記也丟；刪除標記要另外留著，
 * 不然別人刪掉的東西會留在自己的畫布上。
 */
function toCanvasElements(elements: readonly Element[]): Element[] {
  const live = elements.filter((el) => !el.isDeleted && isSendable(el)).sort(byOrder);
  const deleted = elements.filter((el) => el.isDeleted).map((el) => ({ ...el }));
  return [...(restoreElements(live, null) as Element[]), ...deleted];
}

/** 用 Excalidraw 自己的規則合併；前後順序也由它排。 */
export const mergeElements = (local: readonly Element[], remote: readonly Element[], appState: AppState): Element[] =>
  reconcileElements(local, toCanvasElements(remote) as unknown as RemoteElements, appState);
type RemoteElements = Parameters<typeof reconcileElements>[1];

export const raiseVersion = (element: Element, above: number): void => {
  bumpVersion(element as Parameters<typeof bumpVersion>[0], above);
};

export function excalidrawCanvas(api: ExcalidrawImperativeAPI): Canvas {
  const elements = () => api.getSceneElementsIncludingDeleted() as readonly Element[];
  return {
    elements,
    editing() {
      const { editingTextElement, resizingElement, newElement, multiElement, editingLinearElement } = api.getAppState();
      const ids = [editingTextElement, resizingElement, newElement, multiElement].map((el) => el?.id);
      return new Set([...ids, editingLinearElement?.elementId].filter((id): id is string => !!id));
    },
    merge(remote) {
      api.updateScene({
        elements: mergeElements(elements(), remote, api.getAppState()),
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    },
    raise: raiseVersion,
  };
}
