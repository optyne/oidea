import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Namespace, Socket } from 'socket.io';
import { WhiteboardService } from './whiteboard.service';
import { WhiteboardPagesService } from './whiteboard-pages.service';
import { Collaborator } from './page-rooms';
import { Refused } from './scene';
import { SceneElement, isSafeId } from './scene-element';
import { WsAuthService } from '../auth/ws-auth';
import { corsOriginFromEnv } from '../common/cors-origin';
import { WsAck, isNonEmptyId, wsDeny } from '../common/ws-response';

const roomOf = (pageId: string) => `page:${pageId}`;

/** 一則訊息最多幾個元素（socket.io 單則上限 1 MB，正常使用遠小於此）。 */
const MAX_ELEMENTS_PER_MESSAGE = 10_000;
/** 游標訊息最多帶幾個選取中的元素。 */
const MAX_SELECTED_IDS = 500;

/** 這條連線加入（或正在加入）的頁。 */
const pagesOf = (client: Socket): Set<string> => (client.data.whiteboardPages ??= new Set<string>());

/**
 * 白板的即時同步（spec §6.2）。內容由 `WhiteboardPagesService` 保管與合併，這裡只負責收送：
 * joinPage、pageUpdate、pagePointer、leavePage；送出 pageUpdate、pagePointer、pageCollaborators、pageRemoved。
 */
@WebSocketGateway({
  cors: {
    // 與 main.ts 同一套：CORS_ORIGIN 白名單，沒設則允許任何來源
    origin: corsOriginFromEnv,
    credentials: true,
  },
  namespace: '/whiteboard',
})
export class WhiteboardGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  /** 有 namespace 的 gateway，注入的是 Namespace（`.use()` 只作用在 /whiteboard）。 */
  @WebSocketServer()
  server: Namespace;

  constructor(
    private readonly boards: WhiteboardService,
    private readonly wsAuth: WsAuthService,
    private readonly pages: WhiteboardPagesService,
  ) {}

  /** 握手時以 `handshake.auth.token`（access token）驗身分；失敗的連線不會進到 handleConnection。 */
  afterInit(server: Namespace) {
    this.wsAuth.attach(server, 'whiteboard');
    this.pages.channel = {
      send: (pageId, event, payload, exceptSocketId) => {
        const room = server.to(roomOf(pageId));
        (exceptSocketId ? room.except(exceptSocketId) : room).emit(event, payload);
      },
      evict: (pageId, socketId) => {
        const socket = server.sockets.get(socketId);
        if (!socket) return;
        pagesOf(socket).delete(pageId);
        socket.leave(roomOf(pageId));
        socket.emit('pageRemoved', { pageId });
      },
    };
  }

  /** 連線真的建立後才登記到 SocketRegistry、排到期斷線；沒通過 middleware 的 socket 斷線（防禦）。 */
  async handleConnection(client: Socket) {
    this.wsAuth.onConnected(client);
  }

  handleDisconnect(client: Socket) {
    const joined = [...pagesOf(client)];
    pagesOf(client).clear();
    for (const pageId of joined) this.pages.rooms.leave(pageId, client.id);
  }

  /** 開始看一頁：與 HTTP 同一個 assertAccess；回目前內容與在線名單，之後收得到這一頁的更新。 */
  @SubscribeMessage('joinPage')
  async handleJoinPage(
    client: Socket,
    payload: { boardId: string; pageId: string },
  ): Promise<WsAck<{ elements: SceneElement[]; collaborators: Collaborator[] }>> {
    const { boardId, pageId } = payload ?? {};
    if (!isNonEmptyId(boardId) || !isNonEmptyId(pageId)) return wsDeny(client, 'joinPage', 'bad_request');
    pagesOf(client).add(pageId);
    try {
      await this.boards.assertAccess(client.data.userId, boardId);
      const page = await this.pages.join(boardId, pageId, client.data.userId, client.id, () => {
        // 等資料庫的期間已經斷線或離開，就不要登記，否則名單上會多一個不存在的人
        if (!client.connected || !pagesOf(client).has(pageId)) return false;
        void client.join(roomOf(pageId));
        return true;
      });
      return { ok: true, ...page };
    } catch (err) {
      if (!this.pages.rooms.member(pageId, client.id)) pagesOf(client).delete(pageId);
      return wsDeny(client, 'joinPage', err);
    }
  }

  /**
   * 改過的元素。要先 joinPage，而且每次都重新確認工作空間成員身分。
   * `rejected` 是伺服器版本比較新的元素，送的人照收；`refused` 是沒有收下的（格式不對、太大、頁面滿了）。
   */
  @SubscribeMessage('pageUpdate')
  async handlePageUpdate(
    client: Socket,
    payload: { pageId: string; elements: unknown[] },
  ): Promise<WsAck<{ rejected?: SceneElement[]; refused?: Refused[] }>> {
    const { pageId, elements } = payload ?? {};
    if (!isNonEmptyId(pageId) || !Array.isArray(elements) || elements.length > MAX_ELEMENTS_PER_MESSAGE) {
      return wsDeny(client, 'pageUpdate', 'bad_request');
    }
    try {
      const { newer, refused } = await this.pages.rooms.update(pageId, client.id, elements, (workspaceId) =>
        this.boards.assertMember(client.data.userId, workspaceId),
      );
      return {
        ok: true,
        ...(newer.length > 0 ? { rejected: newer } : {}),
        ...(refused.length > 0 ? { refused } : {}),
      };
    } catch (err) {
      return wsDeny(client, 'pageUpdate', err);
    }
  }

  /** 游標與選取：只轉給同一頁的其他人，不保存，來不及送就丟掉。 */
  @SubscribeMessage('pagePointer')
  handlePagePointer(client: Socket, payload: unknown): void {
    const cursor = parseCursor(payload);
    const member = cursor && this.pages.rooms.member(cursor.pageId, client.id);
    if (!member) return;
    client.to(roomOf(cursor.pageId)).volatile.emit('pagePointer', { ...cursor, ...member });
  }

  @SubscribeMessage('leavePage')
  handleLeavePage(client: Socket, payload: { pageId: string }): WsAck {
    const { pageId } = payload ?? {};
    if (!isNonEmptyId(pageId)) return wsDeny(client, 'leavePage', 'bad_request');
    pagesOf(client).delete(pageId);
    void client.leave(roomOf(pageId));
    this.pages.rooms.leave(pageId, client.id);
    return { ok: true };
  }
}

interface Cursor {
  pageId: string;
  pointer: { x: number; y: number; tool: 'pointer' | 'laser' };
  button: 'up' | 'down';
  selectedElementIds: Record<string, true>;
}

/** 只留下需要的欄位並確認型別：這些會直接畫在別人的畫布上。 */
function parseCursor(payload: unknown): Cursor | null {
  const { pageId, pointer, button, selectedElementIds } = (payload ?? {}) as Record<string, unknown>;
  const { x, y, tool } = (pointer ?? {}) as Record<string, unknown>;
  if (!isNonEmptyId(pageId) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const selected =
    typeof selectedElementIds === 'object' && selectedElementIds !== null ? Object.keys(selectedElementIds) : [];
  return {
    pageId,
    pointer: { x: x as number, y: y as number, tool: tool === 'laser' ? 'laser' : 'pointer' },
    button: button === 'down' ? 'down' : 'up',
    selectedElementIds: Object.fromEntries(
      selected.filter(isSafeId).slice(0, MAX_SELECTED_IDS).map((id) => [id, true] as const),
    ),
  };
}
