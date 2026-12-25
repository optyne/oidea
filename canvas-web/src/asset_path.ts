/// <reference types="vite/client" />

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}

// 字型從自己的主機拿：打包後在 /canvas/fonts/（見 vite.config.ts），開發時直接讀套件裡的。
// 要在 Excalidraw 載入之前設好，所以 main.tsx 第一個就匯入這個檔。
window.EXCALIDRAW_ASSET_PATH = import.meta.env.DEV
  ? `${import.meta.env.BASE_URL}node_modules/@excalidraw/excalidraw/dist/prod/`
  : import.meta.env.BASE_URL;

export {};
