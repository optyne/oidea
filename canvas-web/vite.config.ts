import { cpSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** 部署路徑固定在 /canvas/（與 Flutter web 同源，由同一個 nginx 服務）。 */
const BASE = '/canvas/';

/**
 * 字型由自己的主機提供。
 *
 * Excalidraw 先照 `window.EXCALIDRAW_ASSET_PATH`（見 src/asset_path.ts）找字型，但一定會把
 * esm.sh 加在最後當備援，任何一個字型檔載不到就會去外部網站抓。這裡把備援網址換成自己的路徑，
 * 並把套件裡的字型（約 14 MB）複製到打包結果；字型檔不進版本庫。
 */
function selfHostedFonts(): Plugin {
  // 套件裡是一整個樣板字串：`https://esm.sh/${套件名稱與版本}/dist/prod/`
  const fallback = /`https:\/\/esm\.sh\/.*?\/dist\/prod\/`/g;
  const fonts = resolve(__dirname, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts');
  let replaced = 0;
  let outDir = '';
  return {
    name: 'self-hosted-fonts',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    transform(code, id) {
      if (!id.includes('@excalidraw/excalidraw/dist') || !code.includes('esm.sh')) return null;
      return {
        code: code.replace(fallback, () => {
          replaced++;
          // 會被拿去當 new URL() 的基底，要完整網址
          return `(window.location.origin+${JSON.stringify(BASE)})`;
        }),
        map: null,
      };
    },
    generateBundle(_options, bundle) {
      // 換了 Excalidraw 版本、網址寫法不同時要在打包就停下來，不要悄悄恢復成向外部抓
      if (replaced === 0) this.error('找不到 Excalidraw 的備援字型網址，請重新確認 vite.config.ts 的取代規則');
      for (const file of Object.values(bundle)) {
        if (file.type === 'chunk' && file.code.includes('esm.sh')) this.error(`${file.fileName} 仍有外部字型網址`);
      }
    },
    writeBundle() {
      if (!existsSync(fonts)) this.error(`找不到字型資料夾：${fonts}`);
      cpSync(fonts, resolve(outDir, 'fonts'), { recursive: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), selfHostedFonts()],
  base: BASE,
  test: {
    environment: 'jsdom',
    setupFiles: ['src/testing/setup.ts'],
    // Excalidraw 的套件入口用了沒有副檔名的匯入（roughjs/bin/rough），要經過 Vite 處理
    server: { deps: { inline: [/@excalidraw/, /roughjs/] } },
  },
});
