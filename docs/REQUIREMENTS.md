# Oidea 協作平台 — 需求追蹤文件

> 最後更新：2026-10-26
> 狀態標記：`[ ]` 未動　`[~]` backend + 單元測試綠、UI 未動　`[x]` backend + UI + 整合測試皆通

## 概述

Oidea 是一個整合即時通訊、專案管理、會議系統、白板協作編輯的全平台應用。
參考產品：JANDI、Slack、Affine。

**技術棧：** Flutter (Web/iOS/Android) + NestJS + PostgreSQL + Redis + Docker Compose

---

## 功能需求清單

### P0 — 基礎建設 (Foundation)

| ID   | 功能                 | 描述                                 | 狀態   |
| ---- | -------------------- | ------------------------------------ | ------ |
| F-01 | 專案初始化           | Flutter + NestJS 專案結構建立        | `[x]`  |
| F-02 | Docker Compose       | PostgreSQL + Redis + MinIO 容器編排  | `[x]`  |
| F-03 | 資料庫 Schema        | Prisma ORM 完整 Schema 設計          | `[x]`  |
| F-04 | 認證系統             | JWT 登入/註冊/Token 刷新             | `[x]` H0 起 refresh token 換發＋盜用偵測；H1 起正式環境關閉帳密註冊與登入，改走 SSO（見 S-01） |
| F-05 | 使用者管理           | 個人資料、大頭照、狀態               | `[~]`  |
| F-06 | 工作空間             | 建立/加入/切換工作空間               | `[x]`  |
| F-07 | 成員管理             | 邀請成員、角色權限 (Owner/Admin/Member) | `[x]`  |
| F-08 | 基礎 UI 框架         | 導航、佈局、主題系統                 | `[~]`  |
| F-09 | API Client           | REST + WebSocket 封裝                | `[x]`  |

### P1 — 即時通訊模組 (Chat)

| ID   | 功能                 | 描述                                 | 狀態   |
| ---- | -------------------- | ------------------------------------ | ------ |
| C-01 | 公開頻道             | 所有人可見、可加入的頻道             | `[x]`  |
| C-02 | 私有頻道             | 需邀請才能加入的頻道                 | `[x]`  |
| C-03 | 一對一私訊           | 直接訊息 (DM)                        | `[x]`  |
| C-04 | 文字訊息             | Markdown 支援、程式碼區塊            | `[x]`  |
| C-05 | 檔案訊息             | 圖片、文件上傳與預覽                 | `[x]`  |
| C-06 | Thread 討論串        | 訊息回覆串、展開/收合                | `[x]`  |
| C-07 | 表情反應             | 對訊息添加表情符號反應               | `[x]`  |
| C-08 | @提及                | @使用者、@頻道、@所有人              | `[~]`  |
| C-09 | 已讀狀態             | 訊息已讀/未讀標記                    | `[ ]`  |
| C-10 | 正在輸入             | 即時顯示「正在輸入...」              | `[x]`  |
| C-11 | 訊息搜尋             | 全文搜尋歷史訊息                     | `[~]`  |
| C-12 | 訊息編輯/刪除        | 編輯已發送訊息、刪除訊息             | `[~]`  |
| C-13 | 置頂訊息             | 頻道內釘選重要訊息                   | `[~]`  |
| C-14 | 推播通知             | FCM/APNs 遠端推播                    | `[ ]`  |
| C-15 | 訊息範本 / 片段庫    | 員工常用公告文案存為 snippet 重用      | `[~]` backend + 測試 (13/13 綠)，UI 未動。詳見 [tests/C-15.md](./tests/C-15.md) |
| C-16 | 跨頻道廣播           | 一則訊息同時發到多個頻道 / 工作群組    | `[~]` backend + 測試 (8/8 綠)，UI 未動。詳見 [tests/C-16.md](./tests/C-16.md) |
| C-17 | 排程訊息             | 指定時間自動發送                       | `[~]` backend + scheduler + 測試 (18/18)，UI 未動。詳見 [tests/C-17.md](./tests/C-17.md) |
| C-18 | 訊息轉任務 / 文件    | 訊息直接建立任務卡片或文件條目         | `[~]` backend (message→task) + 測試 (9/9)，message→row/snippet 與 UI 未動。詳見 [tests/C-18.md](./tests/C-18.md) |
| C-19 | 內部連結預覽         | 文件 / 任務 / 資料列貼到頻道顯示預覽卡 | `[ ]`  |

### P2 — 專案管理模組 (Project Management)

| ID   | 功能                 | 描述                                 | 狀態   |
| ---- | -------------------- | ------------------------------------ | ------ |
| P-01 | 專案 CRUD            | 建立/讀取/更新/刪除專案              | `[x]`  |
| P-02 | 看板檢視             | Kanban Board 拖曳式介面              | `[x]`  |
| P-03 | 自訂欄位             | 看板欄位新增/重新命名/排序           | `[~]`  |
| P-04 | 任務卡片             | 標題、描述、負責人、截止日           | `[x]`  |
| P-05 | 任務標籤             | 自訂顏色標籤分類                     | `[x]`  |
| P-06 | 任務優先級           | 緊急/高/中/低 優先級                 | `[x]`  |
| P-07 | 任務評論             | 任務內討論串                         | `[x]`  |
| P-08 | 子任務               | 任務內 Checklist                     | `[x]`  |
| P-09 | 清單檢視             | 表格式任務列表                       | `[ ]`  |
| P-10 | 甘特圖檢視           | 時間軸甘特圖顯示                     | `[ ]`  |
| P-11 | 篩選與搜尋           | 依負責人/標籤/狀態/日期篩選          | `[x]`  |
| P-12 | 活動日誌             | 任務變更歷史記錄                     | `[x]`  |
| P-13 | 拖曳排序             | 任務跨欄位拖曳、欄位內排序           | `[x]`  |
| P-14 | 重複任務             | 每年 / 每月 / 每週循環 (如年度維護請款) | `[~]` backend + 測試 (10/10)，UI 未動；`addRecurrence` 搬到 common/ 與 D-07 共用。詳見 [tests/P-14.md](./tests/P-14.md) |
| P-15 | 自動化規則           | 條件觸發動作 (狀態變更 → 通知 / 指派)   | `[~]` backend (trigger: task_completed；actions: notify_user / post_to_channel) + hook 入 TasksService + 測試 (21/21)，UI 未動。詳見 [tests/P-15.md](./tests/P-15.md) |
| P-16 | 外部通知             | 任務事件自動推到指定頻道                | `[ ]`  |

### P3 — 會議系統模組 (Meeting)

| ID   | 功能                 | 描述                                 | 狀態   |
| ---- | -------------------- | ------------------------------------ | ------ |
| M-01 | 會議排程             | 建立會議、設定時間與參與者           | `[x]`  |
| M-02 | 行事曆介面           | 日/週/月檢視的行事曆                 | `[~]`  |
| M-03 | WebRTC 視訊通話      | 多人視訊會議                         | `[ ]`  |
| M-04 | 語音通話             | 純語音會議                           | `[ ]`  |
| M-05 | 螢幕分享             | 分享整個螢幕或特定視窗               | `[ ]`  |
| M-06 | 會議即時筆記         | 協作編輯會議記錄                     | `[ ]`  |
| M-07 | 會議連結             | 產生可分享的會議連結                 | `[x]`  |
| M-08 | 參與者管理           | 靜音/取消靜音、移除參與者            | `[ ]`  |
| M-09 | 虛擬背景             | 背景模糊或替換                       | `[ ]`  |
| M-10 | 會議記錄             | 歷史會議清單與記錄                   | `[ ]`  |

### P6 — 知識管理（Notion 風）

| ID   | 功能               | 描述                                                                 | 狀態   |
| ---- | ------------------ | -------------------------------------------------------------------- | ------ |
| K-01 | Page 巢狀樹        | KnowledgePage 支援 parentId 巢狀；UI 側邊樹狀導覽                   | `[x]`  |
| K-02 | Block 編輯器       | text / h1 / h2 / h3 / todo / bullet / numbered / quote / code / divider / image | `[x]` |
| K-03 | Block 轉換         | 同一 block 可切換型別（popup 選單）                                  | `[x]`  |
| K-04 | Block debounce 儲存 | 編輯 800ms 靜置後自動整頁覆蓋儲存                                   | `[x]`  |
| K-05 | Database           | 可掛在 Page 下，定義 properties；table view 顯示                     | `[x]`  |
| K-06 | Property 型別      | text / number / currency / select / multi_select / date / checkbox / url | `[~]` |
| K-07 | Row CRUD + 點擊編輯 | 點 row 開啟編輯 dialog，含 select／date picker                      | `[x]`  |
| K-08 | 記帳範本           | `POST /databases/finance-log` 一鍵建立含 5 欄預設記帳表              | `[x]`  |
| K-09 | 記帳月份彙總       | 收入／支出／淨額 + 分類 chips；前端自動帶當月                        | `[x]`  |
| K-10 | Kanban / Calendar view | 目前僅 table view；kanban 以既有 P-02 取代、calendar 未實作      | `[ ]`  |
| K-11 | Inline database    | 目前以獨立 page-kind 呈現；尚未支援一頁多 database                   | `[ ]`  |
| K-12 | 拖曳排序 Page／Row | 位置欄位已就位，拖曳 UI 未接                                         | `[ ]`  |

### P5 — ERP 模組（費用報銷／考勤／權限）

| ID   | 功能                 | 描述                                                         | 狀態   |
| ---- | -------------------- | ------------------------------------------------------------ | ------ |
| E-01 | 報銷單 CRUD          | 金額、類別（差旅／餐費／交通／辦公／其他）、描述             | `[x]`  |
| E-02 | 發票附件             | 上傳 MinIO，關聯 Expense（後端 endpoint 已就位）             | `[~]`  |
| E-03 | 審批流程             | pending → approved／rejected；退回附原因；寫入 ExpenseApproval | `[x]`  |
| E-04 | 付款標記             | 財務角色可將 approved → paid；自動通知申請人                 | `[x]`  |
| E-05 | 狀態彙總             | pending／approved／paid 筆數與金額加總                       | `[x]`  |
| E-06 | 單據取消             | 申請人可取消 pending 狀態的單據                              | `[x]`  |
| A-01 | 上下班打卡           | 每日唯一 Attendance；workMinutes 自動計算                    | `[x]`  |
| A-02 | 今日／月份查詢       | 前端本月列表、工時統計                                       | `[x]`  |
| A-03 | 地點／備註           | 可選填（文字欄位）                                           | `[x]`  |
| A-04 | 工作空間出勤報表     | HR／Admin 可查全員日期區間紀錄                               | `[~]` backend（`GET attendance/workspace/:id/report`，`attendance.report` 權限）＋單元測試；Flutter 只有 API client 方法，沒有畫面（2026-10-26 更正，原標 `[x]`） |
| A-05 | 請假申請             | 特休／病假／事假／無薪／其他                                 | `[x]`  |
| A-06 | 請假審批             | HR／Admin 可核准／退回，自動通知                             | `[x]`  |
| R-01 | 角色擴充             | WorkspaceMember.role 支援 owner / admin / hr / finance / member | `[x]` |
| R-02 | 權限對映表           | `ROLE_PERMISSIONS` 集中管理功能 key                          | `[x]`  |
| R-03 | PermissionsGuard     | `@RequirePermission('expense.approve')` 等宣告式權限檢查     | `[~]` guard 已套在工作空間管理端點、出勤報表、audit（H0，有測試）；報銷與請假的核准仍在 service 裡用 `hasPermission` 檢查，沒有用 `@RequirePermission`（spec §4.4，H2 起統一；2026-10-26 更正，原標 `[x]`） |
| R-04 | 成員角色管理 UI      | 擁有者／管理員可調整成員角色                                 | `[x]`  |

### P6 — 員工系統與公司帳號單一登入（spec `docs/superpowers/specs/2026-10-26-employee-admin-sso-design.md`）

| ID   | 功能                 | 描述                                                         | 狀態   |
| ---- | -------------------- | ------------------------------------------------------------ | ------ |
| S-01 | 公司帳號單一登入     | Authentik OIDC（後端主導、ticket＋app_verifier）；Web 與 Android；只有員工主檔裡的人能登入 | `[x]` H1：backend＋Flutter 登入頁＋假 IdP 端到端測試。staging 用真的 Mailcow 信箱登入／登出（附截圖）**還沒做** |
| S-02 | 員工主檔匯入         | `npm run employees:import -- <csv>`（upsert，只寫有提供的欄位） | `[x]` H1：CLI＋測試；H2：後台 API `POST /admin/employees/import`（dryRun 預覽、unchanged 計數）＋測試；H2 Flutter：名冊頁「匯入 CSV」（先預覽才能正式匯入、413／invalid_csv 訊息）＋ widget 測試 |
| S-03 | 公司工作空間初始化   | `npm run company:init`（指定或建立唯一的公司工作空間、owner 待移交） | `[~]` H1：只有 CLI＋測試（設計上就是 CLI，沒有畫面） |
| S-04 | 緊急登入（break-glass） | `BREAK_GLASS_OWNER_EMAILS` 名單上的公司 owner 才能用帳密；登入頁「管理者緊急登入」 | `[x]` H1：backend＋登入頁＋測試 |
| S-05 | 正式環境關閉帳密登入 | `AUTH_PASSWORD_LOGIN_ENABLED` 預設關（有 SSO 或 production 時）；註冊回 404 | `[x]` H1：backend＋登入頁依設定隱藏＋測試 |
| S-06 | 員工主檔後台         | 員工／部門 CRUD、離職流程                                     | `[x]` H2：backend（`/admin/employees*`、`/admin/departments*`：名冊不含 bot、部門移動防環、同層不分大小寫不重名、離職撤銷 token／bot／socket 並移出工作空間、owner（含公司工作空間的待移交 owner）須先移交、復職、解除綁定）＋端到端測試；Flutter `/admin/employees`、`/admin/departments`、`/admin/roles`（只改角色，公司工作空間不能邀請或移除成員，後端也回 403）＋ widget 測試；`backend/src/employees/h2-app-contract.spec.ts` 讀 App 原始碼核對錯誤碼與欄位。真機／staging 操作**還沒做** |
| S-07 | 我的資料             | `GET /company/me`：角色、展開的權限、員工資料（部門、依 §4.4 解析的主管）；側欄「後台」依權限顯示 | `[x]` H2：backend＋測試；Flutter「我的資料」頁（`/profile`，唯讀）與側欄／底部導覽的「後台」項目（依權限顯示）＋ widget 測試 |
| S-08 | 審計日誌查詢         | `GET /audit/workspaces/:id`：cursor 分頁、from／to、`prefix.*` 篩選 | `[x]` H2：backend＋測試（回傳改為 `{items, nextCursor}`）；Flutter `/admin/audit`（時間、人、動作、對象；日期與動作前綴篩選、「載入更多」）＋ widget 測試 |
| S-09 | 離職員工的 bot 失效  | `/bot/*` 與一般 API 的 bot token 都拒絕「建立者已停用」的 bot；公司工作空間不能建立 bot | `[x]` H2：backend＋測試（沒有畫面需求） |

### P4 — 白板編輯模組 (Whiteboard)

| ID   | 功能                 | 描述                                 | 狀態   |
| ---- | -------------------- | ------------------------------------ | ------ |
| W-01 | 無限畫布             | 平移、縮放、小地圖導航（excalidraw 頁由 Excalidraw 提供） | `[x]`  |
| W-02 | 畫筆工具             | 自由手繪、多種粗細與顏色             | `[x]`  |
| W-03 | 形狀工具             | 矩形、圓形、三角形、直線、箭頭       | `[x]`  |
| W-04 | 文字工具             | 文字方塊新增與編輯                   | `[x]`  |
| W-05 | 便利貼               | 彩色便利貼筆記                       | `[x]`  |
| W-06 | 連線工具             | 物件之間的連接線                     | `[ ]`  |
| W-07 | 選取與拖曳           | 物件選取、移動、縮放、旋轉（PencilKit 套索：現階段驗證移動；縮放/旋轉未驗） | `[x]`  |
| W-08 | CRDT 協作            | 多人即時同步編輯 (Yjs)               | `[ ]`  |
| W-09 | 顏色面板             | 填充色、邊框色、文字色               | `[x]`  |
| W-10 | 匯出                 | PNG / SVG / PDF 匯出                 | `[ ]`  |
| W-11 | 範本系統             | 預設白板範本 (腦力激盪、流程圖等)    | `[ ]`  |
| W-12 | 復原/重做            | Undo / Redo 歷史操作                 | `[x]`  |
| W-13 | 嵌入連結             | 白板內嵌入聊天/任務連結              | `[ ]`  |

> 2026-08-09 起：白板採「筆記本→頁」結構（WhiteboardPage + PencilKit）。W-07/09/12
> 由 iPad 原生 PencilKit 提供，僅 iOS/iPadOS 可編輯；其他平台唯讀縮圖。
> 舊單張畫布白板仍可開啟（不遷移）。驗收：套索/undo/存檔閉環已於部署環境通過；
> web 縮圖格 UI 通過；縮圖影像顯示待 MinIO 公開 URL 決策；筆壓與防手掌
> （PencilKit 系統行為）待實機 Pencil 補驗。
> 詳見 docs/superpowers/specs/2026-08-09-whiteboard-goodnotes-design.md。

> 2026-08-09 起：頁面雙格式 —— `excalidraw` 頁（Excalidraw 微前端，獨立 Vite+React
> 小 App 同源服務於 `/canvas/`）全平台可編輯；`pencilkit` 頁維持 iPad 手感專屬。
> 建頁依裝置預設（非 iOS → excalidraw；iOS → pencilkit，長按 FAB 可改選），頁面格
> 依 format 分流並標「所有裝置可編」徽章。W-01 無限畫布於 excalidraw 頁達成 `[x]`。
> 已部署驗證：`/canvas/` 回 Excalidraw SPA、`POST pages {format}` 走通；待實機驗收
> Android 筆壓/防手掌與各平台殺頁重開存檔閉環。
> 詳見 docs/superpowers/specs/2026-08-09-crossplatform-whiteboard-design.md。

### P5 — 文件與結構化資料模組 (Docs & Database)

> 用來承載：競品研究、合約請款追蹤、SOP、知識庫等員工長文件 / 表單式工作。

| ID   | 功能                 | 描述                                                        | 狀態   |
| ---- | -------------------- | ----------------------------------------------------------- | ------ |
| D-01 | Block 文件編輯器     | Notion 風格區塊編輯：標題 / 段落 / 表格 / 程式碼 / 引用     | `[ ]`  |
| D-02 | 結構化資料庫         | 自訂欄位 (文字 / 數字 / 貨幣 / 日期 / 單選 / 多選 / 人員)   | `[~]` backend + 測試 (19/19 綠)，UI 未動。詳見 [tests/D-02.md](./tests/D-02.md) |
| D-03 | 多檢視切換           | 同資料集 Table / Kanban / Calendar / Gallery / Timeline     | `[ ]`  |
| D-04 | 檔案附件欄位         | 每列掛 PDF / 圖片 (如合約檔)、可線上預覽                    | `[~]` backend + 測試 (12/12 綠)，UI / 預覽未動。詳見 [tests/D-04.md](./tests/D-04.md) |
| D-05 | 狀態 / 標籤欄位      | 具顏色的狀態 / 標籤 (🔴 未請款 / 🟡 進行中 / 🟢 已結清)      | `[ ]`  |
| D-06 | 公式 / 計算欄位      | 跨欄運算 (未付金額 = 總額 - 已付、逾期天數)                 | `[ ]`  |
| D-07 | 到期與重複提醒       | 單次 / 每年 / 每月提醒 (年度維護費)、可綁任務 C-14 推播     | `[~]` backend + scheduler + 測試 (34/34 綠)，Flutter UI 未動。詳見 [tests/D-07.md](./tests/D-07.md) |
| D-08 | 分享到頻道           | 文件 / 資料列產生卡片貼到頻道、更新自動同步 (配合 C-19)     | `[ ]`  |
| D-09 | 文件 / 資料庫範本    | 預設範本：合約追蹤、競品價錢比較、週報、SOP                 | `[ ]`  |
| D-10 | 版本歷史             | 文件變更回溯、還原指定版本                                  | `[ ]`  |
| D-11 | 檔案 Hub             | 跨文件集中查詢所有附件、依標籤 / 廠商 / 年度篩選            | `[ ]`  |
| D-12 | 雙向連結             | 文件 ↔ 聊天訊息 ↔ 任務 ↔ 白板 互相引用、反向連結自動出現    | `[ ]`  |

---

## 非功能需求

| 類別     | 需求                          | 目標值                    |
| -------- | ----------------------------- | ------------------------- |
| 效能     | 訊息傳遞延遲                  | < 200ms                   |
| 效能     | 白板操作延遲                  | < 100ms (本地)            |
| 效能     | 同時線上使用者 (單工作空間)  | 500+                      |
| 效能     | 視訊會議參與者               | 25人                      |
| 可靠性   | 系統可用率                    | 99.9%                     |
| 安全性   | 資料傳輸加密                  | TLS 1.3                   |
| 安全性   | 密碼儲存                      | bcrypt (salt rounds: 12)  |
| 相容性   | Web 瀏覽器                    | Chrome/Safari/Firefox 最新兩版 |
| 相容性   | iOS                           | iOS 15+                   |
| 相容性   | Android                       | Android 10+               |

---

## 實作階段追蹤

> 「Backend [~]」= Prisma schema + NestJS service/controller + 單元測試綠；UI 未接。
> 「完成 [x]」= 含 Flutter UI + 對應 widget 測試。

| Phase | 名稱              | 功能總數 | Backend [~] | 完成 [x] | 備註                                      |
| ----- | ----------------- | -------- | ----------- | -------- | ----------------------------------------- |
| 1     | 基礎建設          | 9        | 7           | 2        | F-01~F-09 scaffold 已存在                 |
| 2     | 即時通訊          | 19       | 12          | 1        | C-15~C-18 backend 完；C-10 UI 完          |
| 3     | 專案管理          | 16       | 12          | 1        | P-11~P-15 backend 完                      |
| 4     | 會議系統          | 10       | 2           | 1        | scaffold 已存在                           |
| 5     | 白板編輯          | 13       | 4           | 1        | scaffold 已存在                           |
| 6     | 文件與資料庫      | 12       | 3           | 0        | D-02 / D-04 / D-07 backend 完             |
| 7     | ERP（報銷／考勤／權限） | 16 | 15          | 1        | 完整流程 + 自我核准防護                   |
| 8     | 知識管理（Notion 風） | 12 | 8           | 1        | Page + Block + Database + 每頁 ACL        |
| 9     | 平台強化          | -        | 3           | 0        | Audit log / Rate limit / Dokploy ready    |
| 10    | 整合部署          | -        | -           | -        | Dokploy 可部署                            |

---

## 變更日誌

| 日期       | 變更內容                                                                              |
| ---------- | ------------------------------------------------------------------------------------- |
| 2026-03-28 | 初始版本 — 建立完整需求清單                                                           |
| 2026-04-20 | 加入知識庫（Notion 風 Page/Block/Database）與記帳範本；新增 5 個 Prisma 模型          |
| 2026-04-20 | 加入 ERP 模組（費用報銷、打卡、請假、成員角色、權限 Guard）；新增 4 個 Prisma 模型    |
| 2026-04-20 | 完善一輪：通知事件串接、Markdown+@提及、訊息置頂、檔案上傳、看板卡片與篩選、全域錯誤過濾器 |
| 2026-04-20 | 新增 C-15~C-19 / P-14~P-16 — 支援員工長文件、請款追蹤、廣播工作流                     |
| 2026-04-20 | D-02 / D-04 / D-07 backend 實作 + 65 單元測試                                         |
| 2026-04-20 | C-15 訊息範本、C-16 跨頻道廣播、C-17 排程訊息、C-18 訊息轉任務 backend + 48 單元測試  |
| 2026-04-20 | P-14 重複任務、P-15 自動化規則 backend + 31 單元測試 (累積 144/144)                   |
| 2026-04-21 | 修正 ERP 自我核准漏洞、補 migration SQL；KnowledgePage 每頁 ACL + 16 單元測試         |
| 2026-04-21 | Audit log（12 種事件、admin 讀取 API）、rate limiting (@nestjs/throttler)             |
| 2026-04-21 | Dokploy-ready Dockerfile（開機自動 migrate）、/api/health 端點、部署指南              |
| 2026-08-09 | 白板筆記本化：WhiteboardPage model + 6 端點 + PencilKit 畫布（W-07/09/12 完成）       |
| 2026-08-09 | 跨平台白板：頁面 format 欄 + Excalidraw 微前端（canvas-web @ `/canvas/`）+ 各平台宿主；W-01 完成 |
| 2026-10-26 | H0 安全修補、H1 公司帳號單一登入（S-01～S-05）；更正 A-04、R-03 的狀態（原標 `[x]` 與事實不符） |
| 2026-10-27 | H2 員工主檔後台 backend（S-06～S-09）；UI 由 H2 Flutter 另外進行，合併後再更新狀態 |
| 2026-10-27 | H2 整合：S-06～S-08 backend＋Flutter＋測試都到位，改 `[x]`；S-02 補上後台匯入畫面；恢復非公司工作空間的「成員與權限」（邀請、邀請連結），公司工作空間導到後台 |
