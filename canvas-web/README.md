# canvas-web — Oidea 白板的畫布

Excalidraw 包成一個獨立的小網頁，固定放在 `/canvas/`。它不能單獨使用：要由宿主（Flutter App）
載入，token、白板與頁面都由宿主透過橋給它（見 `src/bridge.ts`）。直接用瀏覽器打開只會看到
「請從 Oidea 打開白板。」

- 網頁版：Flutter web 用 iframe 載入**同網域**的 `/canvas/`（網址寫死，不能改）。
- 手機、平板：內嵌瀏覽器載入 `--dart-define=CANVAS_URL=https://…/canvas/`。

正式環境由 `app/Dockerfile` 把 `canvas-web/dist` 放進 nginx 的 `/canvas/`（`app/nginx.conf`）。

## 本機開發：讓 Flutter web 與畫布在同一個網域

`flutter run -d chrome` 自己的開發伺服器沒有 `/canvas/`，白板頁會是空的。改成讓這裡的 Vite
當入口：`/canvas/` 由 Vite 提供，其他路徑全部轉給 Flutter web 的開發伺服器
（`vite.config.ts` 的 `DEV_SERVER`）。

需要三個終端機（後端照最上層 README 的步驟先跑起來，`localhost:3001`）：

```bash
# 1. Flutter web，固定在 8081，不自動開瀏覽器
cd app
flutter run -d web-server --web-port 8081

# 2. 畫布（第一次先 npm ci）
cd canvas-web
npm run dev

# 3. 用瀏覽器開 http://localhost:8080/ （不是 8081）
```

- 改畫布的程式會即時更新；改 Flutter 的程式在第 1 個終端機按 `r` 後重新整理瀏覽器。
- 埠號要換的話：`OIDEA_APP_ORIGIN=http://localhost:9000 OIDEA_CANVAS_PORT=9090 npm run dev`
  （前者是 Flutter web 的網址，後者是瀏覽器要開的埠）。
- 第 1 步還沒跑起來時，`/canvas/` 以外的路徑會回 500／連線錯誤，這是正常的。
- 開發伺服器用的是預先打包好的 Excalidraw，介面的繁體中文補字與自架字型只在打包後才有
  （見 `vite.config.ts` 的說明）。要看打包後的樣子：

  ```bash
  npm run build && npm run preview   # 一樣開 http://localhost:8080/，其他路徑照樣轉給 Flutter web
  ```

## 指令

| 指令 | 做什麼 |
|---|---|
| `npm run dev` | 開發伺服器（`http://localhost:8080/canvas/`，其他路徑轉給 Flutter web） |
| `npm test` | vitest（jsdom；即時連線用 `src/testing/backend.ts` 的真 socket.io 伺服器） |
| `npm run build` | 型別檢查＋打包到 `dist/` |
| `npm run preview` | 用打包結果起同樣的本機伺服器 |

## 測試

`src/__tests__/`，共用的輔助在 `src/testing/`：

- `backend.ts`：測試用的白板後端（真的 socket.io）。
- `mount.tsx`：在 jsdom 掛真的 Excalidraw。
- `elements.ts`：造元素、沒有畫面的畫布。
- `board.test.tsx` 掛整個 `App`（假的只有宿主視窗與 REST），涵蓋換頁、新增頁、頁面被刪、
  iPad 手寫頁、回報給宿主的儲存狀態。
