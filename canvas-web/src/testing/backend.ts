import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server, type Socket } from 'socket.io';
import { type Element, supersedes } from '../elements';
import type { RefusedReason } from '../page_sync';

/**
 * 測試用的後端：真的 socket.io 伺服器，事件與回應的格式照 backend/src/whiteboard/whiteboard.gateway.ts。
 * 內容放在 `elements`，`stop()` 之後再 `start()` 就是後端重啟。
 */
export class TestBackend {
  readonly elements = new Map<string, Element>();
  /** 現在有效的 token。 */
  token = 'token-1';
  /** 每次連線帶來的 token。 */
  readonly seenTokens: unknown[] = [];
  /** 收到、還沒決定要不要回應的攔截點：回 false 就不回應。 */
  answers = true;
  joins = 0;
  /** 每次加入的是哪一頁。 */
  readonly joinedPages: string[] = [];
  /** 不收的元素（id → 原因）。 */
  readonly refuses = new Map<string, RefusedReason>();
  origin = '';
  private io?: Server;
  private port = 0;

  async start(): Promise<this> {
    const http = createServer();
    this.io = new Server(http, { cors: { origin: true } });
    const nsp = this.io.of('/whiteboard');
    nsp.use((socket, next) => {
      this.seenTokens.push(socket.handshake.auth.token);
      if (socket.handshake.auth.token === this.token) next();
      else next(Object.assign(new Error('unauthorized'), { data: { code: 'unauthorized' } }));
    });
    nsp.on('connection', (socket) => this.serve(socket));
    await new Promise<void>((resolve) => http.listen(this.port, '127.0.0.1', resolve));
    this.port = (http.address() as AddressInfo).port;
    this.origin = `http://127.0.0.1:${this.port}`;
    return this;
  }

  async stop(): Promise<void> {
    await this.io?.close();
    this.io = undefined;
  }

  /** 目前的 token 到期：先通知再斷線，之後只收新的。 */
  expire(next: string): void {
    this.token = next;
    for (const socket of this.sockets()) {
      socket.emit('auth_expired');
      socket.disconnect(true);
    }
  }

  removePage(pageId: string): void {
    this.io!.of('/whiteboard').emit('pageRemoved', { pageId });
  }

  private sockets(): Socket[] {
    return [...this.io!.of('/whiteboard').sockets.values()];
  }

  private serve(socket: Socket): void {
    const personOf = ({ id }: Socket) => ({ socketId: id, userId: `user-${id}`, displayName: '同事' });
    const peopleIn = (pageId: string) => this.sockets().filter((s) => s.rooms.has(pageId));
    socket.on('joinPage', ({ pageId }, ack) => {
      this.joins++;
      this.joinedPages.push(pageId);
      if (pageId === 'missing') return ack({ ok: false, error: { code: 'not_found', message: '頁面不存在' } });
      void socket.join(pageId);
      const collaborators = peopleIn(pageId).map(personOf);
      ack({ ok: true, elements: [...this.elements.values()], collaborators });
      socket.to(pageId).emit('pageCollaborators', { pageId, collaborators });
    });
    socket.on('disconnecting', () => {
      for (const pageId of socket.rooms) {
        const collaborators = peopleIn(pageId).filter((s) => s !== socket).map(personOf);
        socket.to(pageId).emit('pageCollaborators', { pageId, collaborators });
      }
    });
    socket.on('pageUpdate', ({ pageId, elements }: { pageId: string; elements: Element[] }, ack) => {
      if (!this.answers) return;
      if (!socket.rooms.has(pageId)) return ack({ ok: false, error: { code: 'forbidden', message: '尚未加入這一頁' } });
      const accepted: Element[] = [];
      const rejected: Element[] = [];
      const refused: { id: string; reason: RefusedReason }[] = [];
      for (const el of elements) {
        const reason = this.refuses.get(el.id);
        if (reason) {
          refused.push({ id: el.id, reason });
          continue;
        }
        const current = this.elements.get(el.id);
        if (!current || supersedes(el, current)) {
          this.elements.set(el.id, el);
          accepted.push(el);
        } else if (supersedes(current, el)) {
          rejected.push(current);
        }
      }
      if (accepted.length > 0) socket.to(pageId).emit('pageUpdate', { pageId, elements: accepted });
      ack({ ok: true, ...(rejected.length > 0 ? { rejected } : {}), ...(refused.length > 0 ? { refused } : {}) });
    });
    socket.on('pagePointer', (cursor) => socket.to(cursor.pageId).emit('pagePointer', { ...cursor, ...personOf(socket) }));
  }
}
