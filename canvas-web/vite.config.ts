import { cpSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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

type Texts = { [key: string]: string | Texts };

const merge = (base: Texts, extra: Texts): Texts => {
  const all = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const old = all[key];
    all[key] = typeof value === 'object' && typeof old === 'object' ? merge(old, value) : value;
  }
  return all;
};

/**
 * 補齊繁體中文：套件的 zh-TW 少了約 90 句（會變成中英夾雜），缺的寫在 src/zh-TW.json。
 * 套件也把素材庫（library）譯成「資料庫」，一起改掉。
 * 開發伺服器用的是預先打包好的套件，不會經過這裡，看到的仍是原本的翻譯。
 */
function completeChinese(): Plugin {
  return {
    name: 'complete-chinese',
    async transform(_code, id) {
      const file = id.split('?')[0];
      if (!/@excalidraw\/excalidraw\/dist\/\w+\/locales\/zh-TW-\w+\.js$/.test(file)) return null;
      const { default: original } = (await import(pathToFileURL(file).href)) as { default: Texts };
      const extra = JSON.parse(readFileSync(resolve(__dirname, 'src/zh-TW.json'), 'utf8')) as Texts;
      const texts = JSON.parse(JSON.stringify(merge(original, extra)).replaceAll('資料庫', '素材庫')) as Texts;
      // Excalidraw 用具名匯出一段一段讀
      const code = Object.entries(texts).map(([name, part]) => `export const ${name} = ${JSON.stringify(part)};`);
      return { code: code.join('\n'), map: null };
    },
  };
}

/**
 * 本機開發時的同網域：`/canvas/` 由這裡提供，其他路徑全部轉給 Flutter web 的開發伺服器，
 * 所以瀏覽器開這個伺服器的網址就等於正式環境的 nginx（Flutter 在 `/`、畫布在 `/canvas/`）。
 * 用法見 README.md。
 */
const APP_ORIGIN = process.env.OIDEA_APP_ORIGIN ?? 'http://localhost:8081';
const DEV_SERVER = {
  port: Number(process.env.OIDEA_CANVAS_PORT) || 8080,
  proxy: { '^/(?!canvas(/|$))': { target: APP_ORIGIN, changeOrigin: true, ws: true } },
};

export default defineConfig({
  plugins: [react(), selfHostedFonts(), completeChinese()],
  base: BASE,
  server: DEV_SERVER,
  preview: DEV_SERVER,
  test: {
    environment: 'jsdom',
    setupFiles: ['src/testing/setup.ts'],
    // Excalidraw 的套件入口用了沒有副檔名的匯入（roughjs/bin/rough），要經過 Vite 處理
    server: { deps: { inline: [/@excalidraw/, /roughjs/] } },
  },
});
