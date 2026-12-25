/**
 * 與宿主（Flutter）的橋，訊息都是 JSON 字串。
 *
 * - 網頁版：畫布在 iframe 裡，宿主是同網域的上一層視窗，兩邊用 postMessage。
 * - 手機版：畫布是內嵌瀏覽器的最上層頁面；送出走 `OideaBridge`，收到的是宿主在這個頁面觸發的事件。
 *
 * 畫布裡可以嵌別的網站（影片等），那些網站也能對這個視窗送訊息，所以每一則都要核對是誰送的。
 *
 * 宿主 → 畫布：init、token、theme、flush。
 * 畫布 → 宿主：ready、tokenRequest、dirty／saved／error、flushed、pageChanged。
 */
export type Theme = 'light' | 'dark';

export interface CanvasInit {
  token: string;
  boardId: string;
  pageId: string;
  /** API 的完整網址，例如 https://example.com/api */
  apiBase: string;
  user: { id: string; displayName: string };
  theme: Theme;
}

export interface HostHandlers {
  onInit(init: CanvasInit): void;
  onTheme(theme: Theme): void;
  /** 宿主要離開這個畫面了：把還沒送的送完。回報是不是全部送到。 */
  onFlush(): Promise<boolean>;
}

export type HostEvent =
  | { type: 'dirty' | 'saved' | 'error' }
  | { type: 'pageChanged'; pageId: string; format: string };

declare global {
  interface Window {
    OideaBridge?: { postMessage(message: string): void };
  }
}

const TOKEN_TIMEOUT_MS = 10_000;

interface Channel {
  send(message: string): void;
  isFromHost(event: MessageEvent): boolean;
}

function findChannel(): Channel | null {
  if (window.parent !== window) {
    const { origin } = window.location;
    return {
      send: (message) => window.parent.postMessage(message, origin),
      isFromHost: (event) => event.source === window.parent && event.origin === origin,
    };
  }
  if (window.OideaBridge) {
    return {
      send: (message) => window.OideaBridge?.postMessage(message),
      // 宿主在頁面裡觸發的事件沒有來源；別的網站用 postMessage 送來的一定有
      isFromHost: (event) => event.source === null && event.origin === '',
    };
  }
  return null;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const themeOf = (value: unknown): Theme => (value === 'dark' ? 'dark' : 'light');

export class HostBridge {
  private initialized = false;
  private asking: Promise<string> | null = null;
  private lastRequest = 0;
  private readonly answers = new Map<string, (token: string) => void>();

  private constructor(
    private readonly channel: Channel,
    private readonly handlers: HostHandlers,
  ) {
    window.addEventListener('message', this.receive);
    this.post({ type: 'ready' });
  }

  /** 沒有宿主（直接用瀏覽器打開畫布網址）時回 null。 */
  static connect(handlers: HostHandlers): HostBridge | null {
    const channel = findChannel();
    return channel && new HostBridge(channel, handlers);
  }

  /** 跟宿主要一個現在有效的 token。同時有好幾個地方要，只問一次。 */
  token(): Promise<string> {
    this.asking ??= this.askToken().finally(() => (this.asking = null));
    return this.asking;
  }

  send(event: HostEvent): void {
    this.post(event);
  }

  close(): void {
    window.removeEventListener('message', this.receive);
  }

  private askToken(): Promise<string> {
    const requestId = String(++this.lastRequest);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.answers.delete(requestId);
        reject(new Error('host did not answer the token request'));
      }, TOKEN_TIMEOUT_MS);
      this.answers.set(requestId, (token) => {
        clearTimeout(timer);
        if (token) resolve(token);
        else reject(new Error('signed out'));
      });
      this.post({ type: 'tokenRequest', requestId });
    });
  }

  private readonly receive = (event: MessageEvent): void => {
    if (!this.channel.isFromHost(event)) return;
    let message: Record<string, unknown> | null;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    switch (message?.type) {
      case 'init':
        this.init(message);
        break;
      case 'token': {
        const requestId = text(message.requestId);
        this.answers.get(requestId)?.(text(message.token));
        this.answers.delete(requestId);
        break;
      }
      case 'theme':
        this.handlers.onTheme(themeOf(message.theme));
        break;
      case 'flush':
        void this.handlers.onFlush().then((saved) => this.post({ type: 'flushed', saved }));
        break;
    }
  };

  private init(message: Record<string, unknown>): void {
    if (this.initialized) return;
    this.initialized = true;
    const user = (message.user ?? {}) as Record<string, unknown>;
    this.handlers.onInit({
      token: text(message.token),
      boardId: text(message.boardId),
      pageId: text(message.pageId),
      apiBase: text(message.apiBase),
      user: { id: text(user.id), displayName: text(user.displayName) },
      theme: themeOf(message.theme),
    });
  }

  private post(message: object): void {
    this.channel.send(JSON.stringify(message));
  }
}
