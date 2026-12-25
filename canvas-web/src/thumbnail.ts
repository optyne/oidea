import { exportToBlob } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';

const SIZE = 512;
const QUIET_MS = 1_500;
const MIN_INTERVAL_MS = 8_000;

/** 目前畫面的 PNG（base64）。縮圖一律用淺色，在列表上不會因為是誰最後改的就變深色。 */
export async function renderThumbnail(api: ExcalidrawImperativeAPI): Promise<string> {
  const blob = await exportToBlob({
    elements: api.getSceneElements(),
    appState: {
      ...api.getAppState(),
      exportBackground: true,
      exportEmbedScene: false,
      exportWithDarkMode: false,
      // 預設跟著螢幕倍率放大，高解析度的裝置會輸出超過 SIZE 的圖
      exportScale: 1,
    },
    files: api.getFiles(),
    mimeType: 'image/png',
    maxWidthOrHeight: SIZE,
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** 自己改過之後，停手一下就更新縮圖；一直在改的時候不會每次都傳。 */
export class ThumbnailKeeper {
  private stale = false;
  private lastAt = -Infinity;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly update: () => Promise<unknown>) {}

  changed(): void {
    this.stale = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), Math.max(QUIET_MS, this.lastAt + MIN_INTERVAL_MS - Date.now()));
  }

  /** 縮圖不是最新的就馬上更新。傳失敗沒關係，下次改動或離開時會再傳。 */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    if (!this.stale) return;
    this.stale = false;
    this.lastAt = Date.now();
    await this.update().catch(() => (this.stale = true));
  }

  dispose(): void {
    clearTimeout(this.timer);
  }
}
