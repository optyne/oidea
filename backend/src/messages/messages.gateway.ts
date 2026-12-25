import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayInit,
} from '@nestjs/websockets';
import { ForbiddenException, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { WsAuthService } from '../auth/ws-auth';
import { ChannelAccessService } from '../channels/channel-access.service';
import { DefaultChannelService } from '../channels/default-channel.service';
import { corsOriginFromEnv } from '../common/cors-origin';
import { WsAck, isNonEmptyId, wsDeny } from '../common/ws-response';
import { channelRoom, userRoom } from '../realtime/events';
import { RealtimeService } from '../realtime/realtime.service';
import { MessageDto } from './message.types';
import { MessagesService } from './messages.service';

const isOptionalText = (value: unknown): value is string | undefined | null =>
  value === undefined || value === null || typeof value === 'string';

/**
 * 預設 namespace：連線、輸入中，以及舊前端的指令。
 * 房間由 `RealtimeService` 照資料庫決定，客戶端要求不了；事件也都由它送出。
 */
@WebSocketGateway({
  cors: {
    // 與 main.ts 同一套：CORS_ORIGIN 白名單，沒設則允許任何來源
    origin: corsOriginFromEnv,
    credentials: true,
  },
})
export class MessagesGateway implements OnGatewayInit, OnGatewayConnection {
  private readonly logger = new Logger(MessagesGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(
    private readonly messages: MessagesService,
    private readonly wsAuth: WsAuthService,
    private readonly access: ChannelAccessService,
    private readonly defaults: DefaultChannelService,
    private readonly realtime: RealtimeService,
  ) {}

  /** 握手時以 `handshake.auth.token`（access token）驗身分；失敗的連線不會進到 handleConnection。 */
  afterInit(server: Server) {
    this.wsAuth.attach(server, 'messages');
    this.realtime.bind(server);
  }

  /**
   * 連線真的建立後才登記到 SocketRegistry、排到期斷線；沒通過 middleware 的 socket 斷線（防禦）。
   * 接著補上「全公司」頻道、放進該在的房間，最後送 `ready`。
   */
  async handleConnection(client: Socket) {
    if (!this.wsAuth.onConnected(client)) return;
    const userId: string = client.data.userId;
    try {
      await this.defaults.ensureForUser(userId);
    } catch (err) {
      // 少了「全公司」還是能聊天，列頻道時會再補一次
      this.logger.warn(`default channel check failed for user ${userId}: ${(err as Error).message}`);
    }
    try {
      await this.realtime.admit(client);
    } catch (err) {
      this.logger.error(`socket setup failed for user ${userId}: ${(err as Error).message}`);
      // 不留下一條收不到任何事件的連線。關掉底層連線，客戶端會自己重連（disconnect() 不會）
      client.conn.close();
    }
  }

  /** 舊前端用。房間早就由伺服器放好了，這裡只檢查權限並回 ack。 */
  @SubscribeMessage('joinChannel')
  async handleJoinChannel(client: Socket, channelId: string): Promise<WsAck> {
    if (!isNonEmptyId(channelId)) return wsDeny(client, 'joinChannel', 'bad_request');
    try {
      await this.access.assertCanPost(client.data.userId, channelId);
      await this.realtime.sync([client.data.userId]);
    } catch (err) {
      return wsDeny(client, 'joinChannel', err);
    }
    return { ok: true };
  }

  /** 舊前端離開畫面時會送。離開畫面不等於退出房間，所以不做事。 */
  @SubscribeMessage('leaveChannel')
  handleLeaveChannel(): void {}

  /** 舊前端用；規則與 `POST /messages` 相同。 */
  @SubscribeMessage('sendMessage')
  async handleMessage(
    client: Socket,
    payload: { channelId: string; content: string; type?: string; parentId?: string; clientId?: string },
  ): Promise<WsAck<{ message: MessageDto }>> {
    if (
      !isNonEmptyId(payload?.channelId) ||
      typeof payload.content !== 'string' ||
      ![payload.type, payload.parentId, payload.clientId].every(isOptionalText)
    ) {
      return wsDeny(client, 'sendMessage', 'bad_request');
    }
    const { channelId, content, type, parentId, clientId } = payload;
    try {
      const message = await this.messages.create(client.data.userId, {
        channelId,
        content,
        type: type || undefined,
        parentId,
        clientId,
      });
      return { ok: true, message };
    } catch (err) {
      const invalid = err instanceof HttpException && err.getStatus() === HttpStatus.BAD_REQUEST;
      return wsDeny(client, 'sendMessage', invalid ? 'bad_request' : err);
    }
  }

  @SubscribeMessage('typing')
  handleTyping(client: Socket, payload: { channelId: string }): WsAck {
    return this.relayTyping(client, 'typing', 'userTyping', payload);
  }

  @SubscribeMessage('stopTyping')
  handleStopTyping(client: Socket, payload: { channelId: string }): WsAck {
    return this.relayTyping(client, 'stopTyping', 'userStopTyping', payload);
  }

  /** 只轉發到自己所在的頻道房間；自己的其他分頁不必收到。 */
  private relayTyping(client: Socket, event: string, outEvent: string, payload: { channelId: string }): WsAck {
    const channelId = payload?.channelId;
    if (!isNonEmptyId(channelId)) return wsDeny(client, event, 'bad_request');
    if (!client.rooms.has(channelRoom(channelId))) {
      return wsDeny(client, event, new ForbiddenException('尚未加入此頻道'));
    }
    const { userId, displayName } = client.data;
    client
      .to(channelRoom(channelId))
      .except(userRoom(userId))
      .emit(outEvent, { userId, displayName, channelId });
    return { ok: true };
  }
}
