/**
 * 測試用的 socket.io 客戶端：用 Node 內建的 WebSocket 直接講 socket.io v5 協定
 * （後端沒有安裝 socket.io-client；做法同 auth/ws-auth.integration.spec.ts）。
 */
export class TestSocket {
  /** 收到的事件，依序。 */
  readonly events: Array<{ event: string; payload: any }> = [];
  id = '';
  closed = false;
  private readonly acks = new Map<number, (value: any) => void>();
  private readonly listeners: Array<(event: string, payload: any) => void> = [];
  private seq = 0;

  private constructor(
    private readonly ws: WebSocket,
    private readonly nsp: string,
  ) {}

  /** 連上 namespace；伺服器拒絕就丟例外。 */
  static connect(origin: string, nsp: string, auth: Record<string, unknown>): Promise<TestSocket> {
    const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`);
    const socket = new TestSocket(ws, nsp);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket connect timeout')), 10_000);
      ws.onerror = () => reject(new Error('socket error'));
      ws.onclose = () => {
        socket.closed = true;
      };
      ws.onmessage = ({ data }) => {
        const message = String(data);
        if (message.startsWith('0{')) ws.send(`40${nsp},${JSON.stringify(auth)}`);
        else if (message === '2') ws.send('3');
        else if (message.startsWith(`40${nsp},`)) {
          clearTimeout(timer);
          socket.id = (JSON.parse(message.slice(nsp.length + 3)) as { sid: string }).sid;
          resolve(socket);
        } else if (message.startsWith(`44${nsp},`)) {
          clearTimeout(timer);
          reject(new Error(message.slice(nsp.length + 3)));
        } else socket.handle(message);
      };
    });
  }

  /** 送出並等 ack。 */
  emit(event: string, payload?: unknown): Promise<any> {
    const id = this.seq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ack for ${event}`)), 10_000);
      this.acks.set(id, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
      this.ws.send(`42${this.nsp},${id}${JSON.stringify([event, payload])}`);
    });
  }

  /** 送出，不等 ack。 */
  send(event: string, payload?: unknown): void {
    this.ws.send(`42${this.nsp},${JSON.stringify([event, payload])}`);
  }

  onEvent(listener: (event: string, payload: any) => void): void {
    this.listeners.push(listener);
  }

  received(event: string): any[] {
    return this.events.filter((e) => e.event === event).map((e) => e.payload);
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise((resolve) => {
      this.ws.onclose = () => {
        this.closed = true;
        resolve();
      };
      this.ws.close();
    });
  }

  private handle(message: string): void {
    const type = message.slice(0, 2);
    const rest = message.slice(this.nsp.length + 3);
    if (type === '42') {
      const [event, payload] = JSON.parse(rest) as [string, any];
      this.events.push({ event, payload });
      for (const listener of this.listeners) listener(event, payload);
    } else if (type === '43') {
      const at = rest.indexOf('[');
      const id = Number(rest.slice(0, at));
      const ack = this.acks.get(id);
      this.acks.delete(id);
      ack?.((JSON.parse(rest.slice(at)) as unknown[])[0]);
    }
  }
}
