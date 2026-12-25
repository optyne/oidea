const TIMEOUT_MS = 8_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 用 Node 22 內建的 WebSocket 直接講 socket.io v5 協定（只給 *.spec.ts），不需要額外裝客戶端套件。
 *
 * 伺服器 `0{…}` → 客戶端 `40{"token":…}` → 伺服器 `40{"sid":…}`（被拒是 `44{…}`）；
 * 事件 `42["名稱",內容]`；要回覆的事件 `42<編號>[…]`，回覆 `43<編號>[內容]`；心跳 `2` → `3`。
 */
export class ChatSocket {
  /** 收到的全部事件，依收到的順序。 */
  readonly received: Array<{ event: string; data: any }> = [];
  /** 伺服器接受握手時完成；被拒就丟出伺服器給的錯誤。 */
  readonly accepted: Promise<void>;
  /** 連線關掉時完成。 */
  readonly closed: Promise<void>;

  private readonly ws: WebSocket;
  private readonly acks = new Map<number, (reply: any) => void>();
  private lastAckId = 0;

  constructor(port: number, token: string) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    this.closed = new Promise((resolve) => (this.ws.onclose = () => resolve()));
    this.accepted = new Promise((resolve, reject) => {
      this.ws.onerror = () => reject(new Error('socket error'));
      this.ws.onmessage = ({ data }) => {
        const packet = String(data);
        if (packet.startsWith('0')) return this.ws.send(`40${JSON.stringify({ token })}`);
        if (packet === '2') return this.ws.send('3');
        const [, type, ackId, body] = /^4(\d)(\d*)(.*)$/s.exec(packet) ?? [];
        if (type === '0') resolve();
        else if (type === '4') reject(new Error(body));
        else if (type === '2') {
          const [event, payload] = JSON.parse(body);
          this.received.push({ event, data: payload });
        } else if (type === '3') this.acks.get(Number(ackId))?.(JSON.parse(body)[0]);
      };
    });
  }

  /** 到目前為止收到的某一種事件。 */
  of(event: string): any[] {
    return this.received.filter((r) => r.event === event).map((r) => r.data);
  }

  /** 等到某個事件，回傳內容；已經收到的也算。 */
  async waitFor(event: string, matches: (data: any) => boolean = () => true): Promise<any> {
    for (const deadline = Date.now() + TIMEOUT_MS; Date.now() < deadline; await sleep(5)) {
      const hit = this.of(event).find(matches);
      if (hit !== undefined) return hit;
    }
    throw new Error(`沒有等到 ${event}；收到的是 ${JSON.stringify(this.received.map((r) => r.event))}`);
  }

  /** 送出事件並等伺服器回覆（ack）。 */
  request(event: string, payload: unknown): Promise<any> {
    const id = ++this.lastAckId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${event} 沒有收到回覆`)), TIMEOUT_MS);
      this.acks.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      this.ws.send(`42${id}${JSON.stringify([event, payload])}`);
    });
  }

  /**
   * 等到伺服器在這之前送出的事件全部收到。同一條連線的封包照順序到，收到一個回覆就表示排在它前面的都到了，
   * 所以「沒有收到某個事件」不必靠多等幾秒來判斷。
   */
  async settle(): Promise<void> {
    await this.request('typing', null);
  }

  /** 忘掉到目前為止收到的事件。 */
  async clear(): Promise<void> {
    await this.settle();
    this.received.length = 0;
  }

  async close(): Promise<void> {
    this.ws.close();
    await this.closed;
  }
}
