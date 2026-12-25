# Oidea — 公司內部聊天與白板

公司自己用的 **Slack 風格聊天**加上**多人同時編輯的白板**。同一個程式碼庫裡還有專案看板、筆記（Notion 風 Page／Block／Database）、檔案庫、試算表與輕量 ERP（報銷／打卡／請假／員工主檔與公司帳號單一登入）。

**開會功能目前不用**：程式還在，但入口預設全部隱藏（建置 Flutter 時加 `--dart-define=FEATURE_MEETINGS=true` 才會出現）。

## 目前有什麼

| 模組 | 現況 |
|------|------|
| 聊天 | 公開／私人頻道、每個工作空間一個「全公司」頻道、私訊（可多人）、討論串、`@提及`（含「所有人」）、表情、編輯／刪除、釘選、檔案與圖片（網頁版可貼上或拖曳）、搜尋（Ctrl／⌘＋K，只搜得到自己看得到的頻道）、每個頻道的未讀與提及數字、上線狀態、正在輸入、鈴鐺通知；網頁版另有瀏覽器桌面通知。全部走 Socket.IO 即時事件，**不是輪詢** |
| 白板 | 白板 → 頁。`excalidraw` 頁在網頁版與手機 App 都能畫，**多人同時編輯**（後端逐元素合併，看得到別人的游標，斷線照畫、重連後合併）；從聊天的「＋」可以新開白板並貼到頻道。`pencilkit` 頁是 iPad 手寫專用，其他裝置只看縮圖 |
| 會議 | 預設隱藏（`FEATURE_MEETINGS`）。排程與行事曆的程式留著，沒有視訊 |
| 專案 | 看板、任務（優先級／標籤／指派／到期日）、篩選、拖曳、活動日誌、任務附件、被指派通知 |
| 筆記 | 巢狀 Page、Block 編輯器、Database（table view）、記帳範本與月份彙總 |
| ERP 與後台 | 報銷、打卡、請假、角色權限；員工主檔、部門、審計日誌；公司帳號單一登入（Authentik OIDC） |
| 平台 | JWT＋refresh token、權限 guard、統一錯誤格式、限流（登入後按使用者算）、有期限的簽章檔案網址 |

各功能的完成狀態見 [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md)。聊天與白板的設計、前後端約定，以及**還沒做完的地方**（第 9 節「已知限制／尚未完成」：例如沒有手機推播、App 不能貼上或拖曳檔案、Android App 的白板不能插入圖片、後端只能跑一個程序）見 [docs/superpowers/specs/2026-12-25-internal-chat-design.md](docs/superpowers/specs/2026-12-25-internal-chat-design.md)。部署見 [docs/DEPLOY_DOKPLOY.md](docs/DEPLOY_DOKPLOY.md)。

## 技術棧

- 前端：Flutter（Web／iOS／Android）＋ Riverpod，在 `app/`
- 白板畫布：Excalidraw 包成的小網頁（Vite＋React），在 `canvas-web/`，由 Flutter 用 iframe（網頁版）或內嵌瀏覽器（手機）載入
- 後端：NestJS＋Prisma，在 `backend/`
- 資料庫：PostgreSQL；Redis（SSO 的 state／ticket 等）
- 檔案儲存：MinIO（檔案內容由後端用簽章網址提供，不直接對外）
- 即時：Socket.IO（聊天在預設 namespace，白板在 `/whiteboard`）。上線狀態與編輯中的白板放在後端程序的記憶體裡，所以**後端只能跑一個程序**
- 容器化：Docker Compose（本機的資料服務）、`backend/Dockerfile` 與 `app/Dockerfile`（部署）

## 快速開始

### 1. 啟動基礎服務

```bash
cd backend
docker compose up -d
```

### 2. 啟動後端

```bash
cd backend
docker compose up -d
cp .env.example .env   # 若已存在 .env，請確認 DATABASE_URL 埠號與下方一致
npm install
npx prisma migrate deploy
npm run start:dev
```

- **PostgreSQL 埠號**：`docker-compose.yml` 將資料庫對外映射為 **`localhost:5433`**（內部仍為 5432），避免與本機或其他 Docker 容器（例如已佔用 5432 的 `postgres`）衝突。`.env` 內 `DATABASE_URL` 必須使用 `5433`。
- 若仍出現 **P1000 認證失敗**：代表連到的不是 Oidea 這顆資料庫（常見是 `.env` 仍寫 `5432` 而該埠為別套服務）。請執行 `docker compose up -d` 並確認 `docker ps` 中有 `oidea-postgres`，且 `DATABASE_URL` 帳密為 `oidea` / `oidea_secret_dev`、埠為 `5433`。
- **`npx prisma migrate dev` 停在「Enter a name for the new migration」**：直接輸入名稱（例如 `init`）後 Enter；若要免互動，改跑 `npx prisma migrate dev --name init`。本 repo 已含初始 migration，一般只需 **`npx prisma migrate deploy`**。
- **P1002 advisory lock 逾時**：多半是另一個終端機仍開著 `migrate dev` 在等待輸入。請在那個視窗 **Ctrl+C** 結束後，再執行 `migrate deploy`。
- **終端機 `zsh: parse error near ')'`**：常是把整段說明（含「`1)`」開頭的中文註解）一起貼進 zsh，`)` 會被當成語法。請**一次只貼一行指令**，或只貼純指令不要貼註解。若出現 `^[[200~` / `^[[201~` 之類亂碼，代表「括號貼上模式」把說明文字也貼進去了，請清掉該行後重打指令。
- **`EADDRINUSE: address already in use :::3001`**：已有程式佔用 **3001**（常見是先前開過的 `npm run start:dev` 仍在背景或其它專案）。請在另一個終端機關掉舊程序：`lsof -i :3001` 查看 PID，再 `kill <PID>`；或關掉跑著 Nest 的那個終端機視窗。亦可暫時在 `backend/.env` 設 `PORT=3002` 並讓 Flutter 的 `API_URL`／`WS_URL` 改連新埠。
- **CORS**：沒設 `CORS_ORIGIN` 時 REST 與 socket（聊天、白板）都允許任何來源，方便本機開發。正式環境請設 `CORS_ORIGIN`（逗號分隔，填 Flutter Web 的網域；REST 與 socket 共用同一份白名單）。
- 單一檔案上傳上限是 `FILE_MAX_SIZE_MB`（預設 50）；App 從 `GET /api/auth/config` 的 `maxUploadBytes` 拿到同一個數字。其他變數的說明都寫在 `backend/.env.example`。

### 3. 啟動 Flutter 前端

```bash
cd app
flutter pub get
flutter run -d chrome
```

可選：以 `--dart-define=API_URL=http://localhost:3001/api` 與 `--dart-define=WS_URL=http://localhost:3001` 指向後端（不給時預設就是 `localhost:3001`）。**實體手機**請改用電腦區網 IP，例如 `--dart-define=BACKEND_HOST=192.168.x.x`（會自動組出 REST `/api` 與 Socket 位址；埠非 3001 時再加 `BACKEND_PORT`）。

要看開會功能時加 `--dart-define=FEATURE_MEETINGS=true`；不加就看不到會議的入口。

⚠️ 只跑 `flutter run -d chrome` 的話**白板頁會是空的**：網頁版固定從同一個網域的 `/canvas/` 載入畫布，而 Flutter 自己的開發伺服器沒有這個路徑。要用白板請照下一步。

### 4. 白板（本機開發：讓 Flutter web 與畫布在同一個網域）

由 `canvas-web` 的開發伺服器當入口：`/canvas/` 它自己提供，其他路徑全部轉給 Flutter web 的開發伺服器，效果跟正式環境的 nginx 一樣。後端先照第 2 步跑起來，然後開兩個終端機：

```bash
# 終端機 A：Flutter web，固定在 8081，不自動開瀏覽器
cd app
flutter run -d web-server --web-port 8081

# 終端機 B：畫布（第一次先 npm ci）
cd canvas-web
npm ci
npm run dev
```

瀏覽器開 **http://localhost:8080/**（不是 8081）。埠號要換時用環境變數 `OIDEA_APP_ORIGIN`（Flutter web 的網址）與 `OIDEA_CANVAS_PORT`（瀏覽器要開的埠），細節見 [canvas-web/README.md](canvas-web/README.md)。

- 正式環境不用這樣做：`app/Dockerfile` 會把 Flutter web 與畫布一起打包，由 nginx 在 `/` 與 `/canvas/` 提供（build context 是 repo 根目錄：`docker build -f app/Dockerfile .`）。
- **手機、桌面 App** 的白板要在建置時給網址，沒有預設的主機：`--dart-define=CANVAS_URL=https://<網頁版網域>/canvas/` 或 `--dart-define=WEB_BASE_URL=https://<網頁版網域>`。Android／iOS 用內嵌瀏覽器載入畫布；Windows／macOS／Linux 沒有內嵌畫布，只有「在瀏覽器開啟」的按鈕。兩個都沒給時，白板頁只會顯示「尚未設定…網址」的說明。

### 5. 建議體驗流程

1. 註冊／登入（本機沒有設 SSO 時可以直接用帳密註冊）
2. 頂端列建立或切換**工作空間**
3. **聊天**（側欄「通訊」）：
   - 每個工作空間都有一個「全公司」頻道，所有人自動加入；可以瀏覽並加入公開頻道、建立公開或私人頻道、開私訊（可多人）
   - 訊息支援 Markdown；輸入 `@` 從名單選人或「所有人」，被提到的人收到通知；回覆開**討論串**；表情、編輯、刪除、釘選都會即時出現在別人的畫面上
   - 檔案：按輸入框的「＋」選檔；網頁版也可以直接貼上或拖曳。圖片直接預覽，其他檔案可以下載
   - 左欄未讀的頻道是粗體加數字，被提到是紅色數字；私訊對象在線上時有綠點
   - Ctrl／⌘＋K 搜尋訊息與檔案，點結果跳到那一則
   - 用兩個帳號、兩個瀏覽器視窗互傳，可以看到即時效果
4. **白板**（側欄「白板」，或聊天輸入框的「＋」→ 新增白板並貼到頻道）：建立後直接進畫布；兩個帳號開同一頁可以同時畫，看得到對方的游標。需要照上面第 4 步把 `/canvas/` 跑起來
5. **通知**：右上角鈴鐺的未讀數跟著即時事件更新（不是輪詢）；點進列表可以跳到那一則訊息，可單筆或全部標為已讀。網頁版可以在聊天裡按「開啟桌面通知」，之後私訊與提及會跳瀏覽器通知
6. **專案**：建立專案 → 進入看板 → 新增任務時可選**優先級／負責人／截止日** → 右上角**篩選** → **長按卡片拖曳到其他欄**；任務詳情可**上傳附件**、查看**活動日誌**
7. **筆記**：
   - 左側 Page 樹，可新建「📄 頁面」、「💰 記帳（含預設欄位）」、「📊 空白資料庫」
   - 頁面內：點任意 block 旁的 `+` 可插入 text/h1/h2/h3/todo/bullet/numbered/quote/code/divider；拖曳圖示可轉換型別或刪除；輸入 800ms 後自動儲存
   - 資料庫：table 顯示 row、點 row 開啟編輯 dialog；**記帳表另外顯示當月收入／支出／淨額與分類小計**
8. **ERP**：
   - **打卡**：上下班一鍵打卡、工時自動計算、本月一覽
   - **報銷**：新建單據（金額／類別／說明）→ 財務／管理員審批或退回（附原因）→ 標記付款；狀態彙總條
   - **請假**：選類別／日期範圍送出 → HR／Admin 核准或退回
   - **成員與權限**：將成員切換為 `admin / hr / finance / member`（`owner` 不可動）

### 6. 跑測試

```bash
# 後端：單元測試；*.pg.spec.ts 需要真的 Postgres（另外建一個測試用的資料庫並套用 migration）
cd backend
npm test
TEST_DATABASE_URL='postgresql://oidea:oidea_secret_dev@localhost:5433/oidea_test?schema=public' npx jest "\.pg\.spec\.ts$"

# Flutter
cd app
flutter analyze --no-fatal-infos && flutter test

# 白板畫布
cd canvas-web
npm test && npm run build
```

## 資料庫 Migration

所有 migration 都在 `backend/prisma/migrations/`，新環境或拉了新的程式之後在 `backend/` 執行：

```bash
npx prisma migrate deploy
```

內部聊天這一輪的 migration 是 `20261225090000_internal_chat`（預設頻道、訊息的 `clientId`、檔案的頻道與物件路徑、白板縮圖時間）。

## API 文件

http://localhost:3001/api/docs

## 授權

MIT License
