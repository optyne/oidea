import type { AppState } from '@excalidraw/excalidraw/types';
import { type Canvas, mergeElements, raiseVersion } from '../canvas';
import { type Element, randomNonce } from '../elements';

type Fields = Partial<Record<string, unknown>>;

const element = (type: string, id: string, over: Fields): Element =>
  ({
    id,
    type,
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: 1,
    version: 1,
    versionNonce: randomNonce(),
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    ...over,
  }) as unknown as Element;

export const rect = (id: string, over: Fields = {}): Element => element('rectangle', id, over);

export const text = (id: string, content: string, over: Fields = {}): Element =>
  element('text', id, {
    text: content,
    originalText: content,
    fontSize: 20,
    fontFamily: 5,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    autoResize: true,
    lineHeight: 1.25,
    ...over,
  });

const idle = {
  editingTextElement: null,
  resizingElement: null,
  newElement: null,
  multiElement: null,
  editingLinearElement: null,
};

/** 沒有畫面的畫布：元素、合併與前後順序用的是真的 Excalidraw 程式。 */
export class PlainCanvas implements Canvas {
  scene: Element[] = [];
  /** 正在編輯的元素。 */
  active = new Set<string>();
  merges = 0;
  onChange = () => {};

  elements() {
    return this.scene;
  }

  editing() {
    return this.active;
  }

  merge(remote: readonly Element[]) {
    this.merges++;
    this.replace(mergeElements(this.scene, remote, this.appState));
  }

  raise = raiseVersion;

  /** 畫一個新的；前後順序跟 Excalidraw 一樣由場景補上。 */
  draw(...added: Element[]) {
    this.replace(mergeElements([...this.scene, ...added], [], this.appState));
  }

  /** 改一個元素（跟 Excalidraw 一樣直接改物件並升版本）。 */
  change(id: string, fields: Fields) {
    const target = this.get(id);
    if (!target) throw new Error(`no element ${id}`);
    Object.assign(target, fields);
    raiseVersion(target, target.version);
    this.onChange();
  }

  erase(id: string) {
    this.change(id, { isDeleted: true });
  }

  /** 整個換掉，沒有留下刪除標記。 */
  replace(scene: Element[]) {
    this.scene = scene;
    this.onChange();
  }

  get(id: string): Element | undefined {
    return this.scene.find((el) => el.id === id);
  }

  /** 看得到的元素 id，依前後順序。 */
  visible(): string[] {
    return this.scene.filter((el) => !el.isDeleted).map((el) => el.id);
  }

  private get appState(): AppState {
    const editingTextElement = this.scene.find((el) => this.active.has(el.id)) ?? null;
    return { ...idle, editingTextElement } as unknown as AppState;
  }
}
