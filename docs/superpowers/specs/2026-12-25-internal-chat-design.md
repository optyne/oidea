# 公司內部聊天＋白板：設計與前後端約定

日期：2026-12-25　分支：`feat/internal-chat`（起點含 `feat/h3-leave` 與 `feat/whiteboard-crossplatform`）

## 1. 要做什麼

使用者的要求：「建立一個我們自己公司內部用的 Slack，要有白板功能；開會功能不需要。」

- 聊天補到公司每天能用：頻道、私訊、討論串、提及、表情、檔案、搜尋、未讀、通知。
- 白板：電腦上就能畫，多人能同時畫，從聊天室可以直接開。
- 開會：入口全部藏起來，程式碼留著（`FEATURE_MEETINGS`，預設關）。

原則：公司不大，先做基礎的。沿用現有的外觀與結構，不重寫；後端只有一個程序，不做多機同步。

### 不做（這一輪）

手機推播、已讀名單、語音訊息、訊息排程的新功能、訪客帳號、端對端加密、白板的留言與版本歷史。

## 2. 現況要補的洞

| 問題 | 後果 |
|---|---|
| 加入頻道只擋「私人」，沒檢查工作空間 | 知道 id 就能加入別人的私訊 |
| 全域搜尋不看頻道權限 | 搜得到私人頻道的內容 |
| 檔案庫列出工作空間全部檔案；任何人都能刪 | 私訊的附件全公司看得到、刪得掉 |
| 提及會通知看不到頻道的人，還附內容預覽 | 私人頻道內容外流 |
| 表情、釘選、編輯、刪除不廣播；沒有未讀 | 要重新整理才看得到 |
| 檔案網址是連不到的內部位址 | 圖片與下載全壞 |
| 限流按 IP 算，每分鐘 120 次 | 同一間辦公室的人互相擠掉 |
| 白板整份覆寫；取得、改名、刪除不檢查身分 | 兩個人同時畫會互相蓋掉 |
| 白板每次存檔多一筆縮圖檔案 | 檔案庫被洗版 |

## 3. 共用部分（已在起點提交內，三條線都不要改）

- migration `20261225090000_internal_chat`：`channels.isDefault`、`messages.clientId`、`files.channelId/objectKey/internal`、`whiteboard_pages.thumbnailAt`，以及舊附件的頻道回填。
- `channels/channel-access.service.ts`：頻道權限的唯一出處（`assertCanRead`／`assertCanPost`／`assertCanManage`／`readableWhere`）。
- `storage/`：`StorageService`（物件儲存）、`UrlSigner`（簽章網址）、`FilePresenter`（檔案列 → 回給客戶端的格式）。
- `common/testing/pg.ts`：真的 Postgres 測試（`*.pg.spec.ts`、`describePg`、`seedWorkspace`）。
- `app/lib/core/network/api_url.dart`：`resolveApiUrl()`。

需要改共用部分時，在回報裡說明，不要自己改。

## 4. 資料格式

時間一律 ISO 8601 UTC 字串。錯誤格式沿用現況：`{ statusCode, message, code?, … }`，本文的 `code` 是機器可讀錯誤碼。

```ts
type UserBrief = { id; username; displayName; avatarUrl: string | null };

type ChannelSummary = {
  id; workspaceId; name;
  type: 'public' | 'private' | 'dm';
  description: string | null; topic: string | null; icon: string | null;
  isDefault: boolean; createdAt; updatedAt;
  displayName: string;          // 公開、私人 = name；私訊 = 其他人的顯示名稱用「、」連起來
  dmUsers: (UserBrief & { online: boolean })[] | null;   // 私訊才有：自己以外的人
  isMember: boolean;
  myRole: 'admin' | 'member' | null;
  canManage: boolean;
  memberCount: number;
  lastReadAt: string | null;    // 沒加入時 null
  lastMessageAt: string | null; // 最後一則主訊息（不含討論串回覆、不含已刪除）
  unreadCount: number;          // 別人發的、晚於 lastReadAt 的主訊息數；沒加入時 0
  mentionCount: number;         // 這個頻道裡還沒讀的提及（含討論串裡的）
  _count: { members: number };  // 舊前端用，等於 memberCount
};

type ChannelDetail = ChannelSummary & {
  members: { userId; role: 'admin' | 'member'; joinedAt; user: UserBrief & { online: boolean } }[];
};

type Reaction = { id; messageId; userId; emoji; createdAt };

type MessageDto = {
  id; channelId; senderId;
  parentId: string | null; broadcastId: string | null; clientId: string | null;
  type: 'text' | 'image' | 'file' | 'whiteboard' | 'system';
  content: string | null; metadata: object | null;
  editedAt: string | null; createdAt; deletedAt: string | null;
  sender: UserBrief;
  reactions: Reaction[];
  files: FileDto[];             // 還沒刪的附件，依上傳順序
  pinned: boolean;
  _count: { replies: number };  // 還沒刪的回覆數
};
```

`FileDto` 見 `storage/file-presenter.ts`。前端顯示附件只看 `files`；`files` 是空的、但 `metadata.url` 有值的是舊訊息，用 `metadata.fileName` 顯示成不能點的檔名。

**已刪除的主訊息**：如果底下還有沒刪的回覆，留一個空殼：`deletedAt` 有值、`content`／`metadata` 為 null、`files`／`reactions` 為空，畫面顯示「此訊息已刪除」。沒有回覆就整則消失。

**白板訊息**：`type: 'whiteboard'`、`metadata: { whiteboardId, title }`。後端檢查白板存在、同一個工作空間，標題以資料庫為準。

### 提及的寫法

- `@[顯示名稱](使用者 id)`、舊式 `@username`、`@[所有人](all)`。
- 「所有人」= 這個頻道目前的成員。
- 只通知看得到這個頻道的人（公開頻道 = 工作空間成員；私人與私訊 = 頻道成員），不通知停用的帳號與自己。

## 5. 後端接口（全部在 `/api` 底下、需要登入，除非另外註明）

### 5.1 頻道

| 接口 | 說明 |
|---|---|
| `GET /channels?workspaceId=` | `ChannelSummary[]`：公開頻道、我加入的私人頻道、我的私訊。先確保「全公司」頻道存在而且我在裡面 |
| `POST /channels` | `{ workspaceId, name, type?: 'public'\|'private', description?, memberIds?: string[] }` → `ChannelSummary`。建立者是頻道管理員 |
| `POST /channels/dm` | `{ workspaceId, userIds: string[] }`（自己以外 1～7 人）→ `ChannelSummary`。同一群人永遠是同一個私訊；兩邊同時按也只會有一個 |
| `GET /channels/:id` | `ChannelDetail`（看得到才給） |
| `PATCH /channels/:id` | `{ name?, description?, topic? }`，要能管理 → `ChannelSummary` |
| `DELETE /channels/:id` | 要能管理；「全公司」與私訊不行。刪除後名稱可以再用 |
| `POST /channels/:id/join` | 公開頻道才行；重複加入不算錯 → `ChannelSummary` |
| `POST /channels/:id/leave` | `{ ok: true }`。「全公司」與私訊不能離開。最後一個管理員離開時，最早加入的人接手；私人頻道沒人了就刪除 |
| `POST /channels/:id/members` | `{ userIds: string[] }`（1～50）→ `ChannelDetail`。頻道成員都能拉人；對象必須是同工作空間、沒停用的人；私訊不行 |
| `DELETE /channels/:id/members/:userId` | 要能管理（移除自己等於離開）；「全公司」與私訊不行 → `ChannelDetail` |
| `POST /channels/:id/read` | `{ lastMessageId?: string, threadId?: string }` → `{ channelId, lastReadAt, unreadCount, mentionCount }`，見下 |

名稱：去頭尾空白與開頭的 `#`，1～50 字，不可以 `dm:` 開頭。

錯誤碼：`channel_name_taken`（409）、`cannot_leave_default`、`cannot_modify_dm`、`invalid_members`（400，附說明）。

**「全公司」頻道**：每個工作空間一個公開頻道，`isDefault = true`，預設名稱「全公司」。不用搬資料：列頻道與 socket 連線時順手補上（不存在就建、不在裡面就加入），要能承受同時發生。已經有同名公開頻道就把它升成預設頻道；同名的是私人頻道就用「全公司公告」。可以改名，由工作空間 owner／admin 管理。

**標記已讀**：
- 帶 `lastMessageId`（必須是這個頻道的訊息）：`lastReadAt` 設成那則訊息的時間，只會往前、不會往回。沒帶就用現在時間。
- 這個頻道裡時間不晚於 `lastReadAt` 的主訊息提及、以及全部討論串提及都算看過；對應的主訊息通知也標成已讀。
- 帶 `threadId` 時不動 `lastReadAt`，只把那個討論串的提及與通知標成已讀。
- 自己發訊息時，自己的 `lastReadAt` 也往前推到那則訊息。

### 5.2 訊息

| 接口 | 說明 |
|---|---|
| `POST /messages` | `{ channelId, content?, type?, metadata?, parentId?, clientId?, fileIds?: string[] }` → `MessageDto` |
| `GET /messages/:id` | `MessageDto` |
| `GET /messages/channel/:channelId?before=<訊息 id>&limit=50` | `MessageDto[]`，新到舊，只有主訊息。`limit` 1～100 |
| `GET /messages/channel/:channelId?around=<訊息 id>&limit=50` | 以那則為中心，前後各一半，新到舊 |
| `GET /messages/thread/:parentId?before=&limit=100` | `MessageDto[]`，舊到新（最近的 `limit` 則回覆） |
| `PUT /messages/:id` | `{ content }`，只能改自己的 → `MessageDto` |
| `DELETE /messages/:id` | 自己的，或能管理這個頻道的人。附件一起刪 |
| `POST /messages/:id/reactions` `{ emoji }`、`DELETE /messages/:id/reactions/:emoji` | → `{ messageId, channelId, parentId, reactions }`；重複按不算錯 |
| `PUT /messages/:id/pin`、`PUT /messages/:id/unpin` | → `{ channelId, messageId, pinned }`；重複按不算錯 |
| `GET /messages/channel/:channelId/pinned` | 維持現況的外層，`message` 換成 `MessageDto`，不含已刪除的 |
| `GET /messages/search/:channelId?q=` | `MessageDto[]`，新到舊最多 50 則，含討論串回覆 |

舊的 `cursor`（時間）參數保留可用。

送出規則：
- 內容最長 10,000 字；內容與附件都沒有 → 400 `empty_message`。
- 要能發言（頻道成員）。`parentId` 必須是同頻道、沒刪除的主訊息，否則 400 `invalid_parent`。
- `type` 只接受 `text`、`image`、`file`、`whiteboard`；`system` 只有後端自己能發。
- `clientId`（最長 64 字）：同一個人用同一個 `clientId` 再送，回傳原本那則，不再廣播、不再通知。
- `fileIds`（最多 10 個）：必須是自己上傳、同工作空間、還沒附在別的訊息、`channelId` 是這個頻道或 null 的檔案，否則 400 `invalid_files`。附上後 `messageId`、`channelId` 一起寫入。訊息與附件在同一個交易裡。

看得到公開頻道但沒加入的人：可以讀，不能發言、按表情、釘選。

**通知**（`notifications` 表，鈴鐺）：
- `mention`：「某某 在 #頻道 提到你」；私訊裡寫「某某 在私訊中提到你」。
- `thread_reply`：討論串有新回覆，通知主訊息的作者與之前回覆過的人（扣掉自己、已經因提及收到通知的人、看不到頻道的人）。
- 一般私訊不進鈴鐺（列表上就有未讀數字），前端用即時事件跳桌面通知。
- 連結：主訊息 `/chat/channel/<頻道 id>?messageId=<訊息 id>`；討論串回覆再加 `&thread=<主訊息 id>`。

### 5.3 即時事件（預設 namespace）

連線後由伺服器決定這個人在哪些房間：`user:<id>`、每個工作空間 `workspace:<id>`、每個加入的頻道 `channel:<id>`（要求仍是工作空間成員）。加入、離開、被移除、被移出工作空間時，伺服器同步調整房間，不用等重連。

- 房間都加好後送 `ready { userId }`。**前端收到 `ready` 才重抓列表與目前頻道**，這樣連線空檔的訊息不會漏。
- 舊的 `joinChannel` 照樣回 ack；`leaveChannel` 變成不做事（離開畫面不等於退出房間）。`sendMessage` 保留給舊前端。

| 事件 | 內容 | 給誰 |
|---|---|---|
| `newMessage` | `MessageDto & { parentReplyCount?: number }`（回覆才有） | 頻道 |
| `messageUpdated` | `MessageDto` | 頻道 |
| `messageDeleted` | `{ id, channelId, parentId, tombstone: boolean, parentReplyCount?: number }` | 頻道 |
| `reactionUpdated` | `{ messageId, channelId, parentId, reactions }` | 頻道 |
| `pinUpdated` | `{ channelId, messageId, pinned }` | 頻道 |
| `channelAdded` | `ChannelSummary`（以收件人的角度） | 本人 |
| `channelUpdated` | `{ id, name, description, topic, memberCount }` | 頻道 |
| `channelRemoved` | `{ channelId, reason: 'left' \| 'removed' \| 'deleted' }` | 本人（刪除時是全部成員） |
| `channelRead` | `{ channelId, lastReadAt, unreadCount, mentionCount }` | 本人（同步其他分頁與裝置） |
| `notification` | `{ notification, unreadCount }` | 本人 |
| `presence` | `{ userId, online }` | 工作空間 |
| `userTyping`／`userStopTyping` | `{ userId, displayName, channelId }` | 頻道，不含自己 |

上線狀態用 `SocketRegistry`：第一條連線算上線、最後一條斷掉算離線；換連線（token 每 15 分鐘到期會重連）不要閃爍，離線事件延後約 10 秒再送。

`GET /workspaces/:id/members` 每個成員加 `online`，不列停用的帳號（管理頁用的是另一組接口）。

### 5.4 檔案

| 接口 | 說明 |
|---|---|
| `POST /files/upload?workspaceId=&channelId=&folderPath=&taskId=` | 帶 `channelId` 要能在那個頻道發言。上限 `FILE_MAX_SIZE_MB`（預設 50），超過回 413 `file_too_large` |
| `GET /files/:id/content?exp=&sig=[&download=1]` | **不用登入**，看簽章。簽章錯或過期 403；檔案已刪 404；支援 `Range` |
| 其餘現有接口 | 回傳一律 `FileDto`（`browse` 另加 `uploader`、`channel: { id, displayName } \| null`） |

- 看得到的檔案 = 工作空間成員，而且（沒有 `channelId`，或看得到那個頻道）。列表、資料夾、單筆、移動、刪除、搜尋都套同一條規則；`internal` 的檔案不列。
- 刪除：上傳者，或工作空間 owner／admin（同樣要看得到）。
- 內容回應：`nosniff`；只有圖片（png、jpeg、gif、webp、avif）、PDF、影音、純文字可以直接開，其他一律當下載；SVG、HTML 一律下載。檔名用 `filename*=UTF-8''…`。`Cache-Control: private`，時間不超過簽章到期。
- 中文檔名不可以變亂碼（multer 預設用 latin1 解檔名）。
- 物件路徑：`<workspaceId>/<檔案 id>`，不放原始檔名。舊檔照舊網址反推路徑，反推不出來回 404。

### 5.5 搜尋與限流

- `GET /search`：訊息只含看得到的頻道，結果加 `parentId`、`channelType`，私訊的 `channelName` 用對方名字；檔案套用 5.4 的規則並回 `FileDto`；已刪除的主訊息底下的回覆照樣找得到。
- 限流：帶有效 token 的請求按「使用者」算（每秒 30、每分鐘 600）；其他照舊按 IP 算（每秒 20、每分鐘 120），登入相關接口維持現在更嚴的額度。檔案內容與白板縮圖這兩個看簽章的接口不計次。

## 6. 白板

### 6.1 規則

- 白板是全公司共用：同工作空間的人都看得到、改得到、刪得掉（軟刪除，刪除前要確認）。所有接口都檢查工作空間成員身分。
- 新白板直接建好第一頁（`excalidraw`）；從列表打開直接進畫布，不用先經過「頁」的列表。多頁時在畫布裡切換。
- `pencilkit`（iPad 原生筆跡）維持整份覆寫，其他裝置只看縮圖。

### 6.2 多人同步

伺服器在記憶體裡保管正在編輯的頁面，逐個元素合併，規則與 Excalidraw 相同：版本大的贏；版本一樣時 `versionNonce` 小的贏；刪除是帶 `isDeleted: true` 的元素，保留 24 小時後才清掉。

- 有改動後 2 秒內寫進資料庫、最久不超過 10 秒；最後一個人離開、以及後端正常關機時立刻寫。
- 接收的元素要檢查格式（id、version、versionNonce 的型別與長度），整頁大小有上限，壞資料不可以讓別人的畫布壞掉。

namespace `/whiteboard`，沿用現有的登入驗證：

| 方向 | 事件 | 內容 |
|---|---|---|
| 前端 → 後端 | `joinPage` | `{ boardId, pageId }` → ack `{ ok, elements, collaborators }` |
| 前端 → 後端 | `pageUpdate` | `{ pageId, elements }`（只送改過的）→ ack `{ ok, rejected?: elements }`，`rejected` 是伺服器版本較新的元素，前端照收 |
| 前端 → 後端 | `pagePointer` | `{ pageId, pointer, button, selectedElementIds }`，可以掉 |
| 前端 → 後端 | `leavePage` | `{ pageId }` |
| 後端 → 前端 | `pageUpdate` | `{ pageId, elements }` |
| 後端 → 前端 | `pagePointer` | `{ pageId, socketId, userId, displayName, pointer, button, selectedElementIds }` |
| 後端 → 前端 | `pageCollaborators` | `{ pageId, collaborators: { socketId, userId, displayName }[] }` |
| 後端 → 前端 | `pageRemoved` | `{ pageId }` |

斷線時本機照畫；重連後重新 `joinPage`，跟伺服器的版本合併，再把本機較新的元素送出去。單次超過約 500 KB 就分批；單一元素太大改走 REST。

| 接口 | 說明 |
|---|---|
| `GET /whiteboard/:boardId/pages/:pageId` | 現況；`excalidraw` 頁要回記憶體裡最新的內容 |
| `PUT /whiteboard/:boardId/pages/:pageId` | `excalidraw` 頁改成「合併」，不是覆寫；同時廣播給正在看的人 |
| `PUT /whiteboard/:boardId/images/:fileId`、`GET` 同路徑 | `{ id, mimeType, dataURL, created }`，畫布裡的圖片；只收圖片格式，5 MB 以內 |
| `PUT /whiteboard/:boardId/pages/:pageId/thumbnail` | `{ thumbnail: base64 PNG }`，存在固定路徑、更新 `thumbnailAt`，不再產生檔案列 |
| `GET /whiteboard/:boardId/pages/:pageId/thumbnail?exp=&sig=` | 不用登入，看簽章 |

頁面列表的 `thumbnailUrl` 是簽章網址（加 `v=<thumbnailAt>` 讓快取更新）；白板列表多回 `pageCount` 與第一頁的 `thumbnailUrl`。

### 6.3 宿主（Flutter）與畫布（canvas-web）的橋

- 訊息都是 JSON 字串。宿主 → 畫布：`init { token, boardId, pageId, apiBase, user: { id, displayName }, theme }`、`token { requestId, token }`。畫布 → 宿主：`ready`、`tokenRequest { requestId }`、`dirty`／`saved`／`error`。
- 畫布每次連線、每次呼叫接口前都用宿主給的有效 token（宿主走 `AuthSession.validAccessToken()`），長時間開著也不會失效。
- 網頁版的畫布網址預設是同網域的 `/canvas/`；手機版才用 `CANVAS_URL`。`postMessage` 一律指定對方的網域，不用 `*`；收到的訊息要核對來源視窗。
- 字型由自己的主機提供，不向外部網站抓。

## 7. 前端（Flutter）

- 左欄分「頻道」「私訊」兩區：未讀粗體加數字，有提及用紅色數字；私訊顯示上線綠點。可以瀏覽並加入公開頻道、建立公開或私人頻道、開私訊（可多人）。
- 訊息：往上捲自動載入更早的；自己的訊息先出現再等後端確認，失敗可以重送；同一則不會出現兩次。多行輸入（Enter 送出、Shift+Enter 換行，中文選字時按 Enter 不可以送出）；貼上或拖曳圖片與檔案；圖片直接預覽、其他檔案可以下載。
- 討論串開著時離開頁面，不影響收訊息。
- 通知與搜尋結果可以跳到那一則並標示出來。
- 瀏覽器通知：使用者自己按「開啟桌面通知」才要求權限；分頁在前景且正在看那個頻道時不跳。
- 沒有作用的按鈕一律拿掉或接上。
- 從聊天的「＋」可以新開白板並貼到頻道。
- 開會：`FEATURE_MEETINGS`（預設 false）關著時，側欄、手機導覽、路由、登入頁文案都看不到。

## 8. 驗證

- 後端：單元測試，加上真的 Postgres（`*.pg.spec.ts`）與真的 socket 連線。併發的地方（私訊建立、預設頻道、重送、附件、白板合併）要有「同時發生」的測試，而且拿掉保護會變紅。
- 前端：元件測試。畫布：vitest。
- 整合：正式打包的網頁版、兩個帳號、兩個瀏覽器實際操作，附截圖。
