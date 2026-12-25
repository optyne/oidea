import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Element, stampOf, supersedes } from '../elements';
import { PageSync, type PushResult, type SyncState } from '../page_sync';
import { PlainCanvas, rect, text } from '../testing/elements';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** 照後端規則（版本大的贏、同版本 nonce 小的贏）保管一頁的伺服器，送達時間可以調。 */
class Server {
  readonly elements = new Map<string, Element>();
  readonly people = new Set<Person>();
  /** 每則訊息多久送到。 */
  delay: () => number = () => 5;
  /** 每則廣播送幾次。 */
  copies: () => number = () => 1;

  merge(from: Person | null, incoming: Element[]): PushResult {
    const accepted: Element[] = [];
    const rejected: Element[] = [];
    for (const el of incoming) {
      const current = this.elements.get(el.id);
      if (!current || supersedes(el, current)) {
        this.elements.set(el.id, el);
        accepted.push(el);
      } else if (supersedes(current, el)) {
        rejected.push(current);
      }
    }
    for (const person of this.people) {
      if (person === from || accepted.length === 0) continue;
      const { connection } = person;
      for (let i = this.copies(); i > 0; i--) {
        setTimeout(() => {
          if (person.connection === connection) person.sync.receive(clone(accepted));
        }, this.delay());
      }
    }
    return rejected.length ? { rejected: clone(rejected) } : {};
  }
}

class Person {
  readonly canvas = new PlainCanvas();
  readonly pushes: Element[][] = [];
  /** 目前的連線；換了號碼就是舊連線的訊息。 */
  connection = 0;
  state: SyncState = { online: false, pending: false, refused: new Map() };
  unsent: string[] = [];
  /** 換成別的回應方式（失敗、不回應…）。 */
  answer: (elements: Element[]) => Promise<PushResult>;
  readonly sync: PageSync;

  constructor(private readonly server: Server) {
    this.answer = (elements) => this.deliver(elements);
    this.sync = new PageSync({
      canvas: this.canvas,
      push: (elements) => {
        this.pushes.push(clone(elements));
        return this.answer(clone(elements));
      },
      onUnsent: (elements) => (this.unsent = elements.map((el) => el.id)),
      onState: (state) => (this.state = state),
    });
    this.canvas.onChange = () => this.sync.changed();
  }

  connect(awayMs = 0) {
    this.connection++;
    this.server.people.add(this);
    this.sync.connected(clone([...this.server.elements.values()]), awayMs);
  }

  disconnect() {
    this.connection++;
    this.server.people.delete(this);
    this.sync.disconnected();
  }

  private deliver(elements: Element[]): Promise<PushResult> {
    const { connection } = this;
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (this.connection !== connection) return reject(new Error('disconnected'));
        const result = this.server.merge(this, elements);
        setTimeout(() => (this.connection === connection ? resolve(result) : reject(new Error('disconnected'))), this.server.delay());
      }, this.server.delay());
    });
  }
}

describe('PageSync（畫布與伺服器的同步）', () => {
  let server: Server;
  const settle = (ms = 2_000) => vi.advanceTimersByTimeAsync(ms);

  /** 伺服器與每個人的畫布都是同一份：同樣的元素、同樣的版本、同樣的前後順序。 */
  const expectSame = (...people: Person[]) => {
    const stamps = (elements: Iterable<Element>) =>
      Object.fromEntries([...elements].map((el) => [el.id, { ...stampOf(el), isDeleted: el.isDeleted }]));
    const expected = stamps(server.elements.values());
    for (const person of people) {
      // 畫了又在送出之前刪掉的，沒有別人看過，伺服器不會有
      const shared = person.canvas.scene.filter((el) => !el.isDeleted || server.elements.has(el.id));
      expect(stamps(shared)).toEqual(expected);
      expect(person.canvas.visible()).toEqual(people[0].canvas.visible());
      expect(person.state.pending).toBe(false);
    }
  };

  const join = (count: number) =>
    Array.from({ length: count }, () => {
      const person = new Person(server);
      person.connect();
      return person;
    });

  beforeEach(() => {
    vi.useFakeTimers();
    server = new Server();
  });
  afterEach(() => vi.useRealTimers());

  describe('一起編輯', () => {
    it('兩個人同時畫不同的東西 → 兩邊與伺服器完全一樣', async () => {
      const [a, b] = join(2);
      a.canvas.draw(rect('from-a'));
      b.canvas.draw(rect('from-b'));
      await settle();
      expect(a.canvas.visible().sort()).toEqual(['from-a', 'from-b']);
      expectSame(a, b);
    });

    it('同時改同一個元素 → 收斂到同一個版本', async () => {
      const [a, b] = join(2);
      a.canvas.draw(rect('shared'));
      await settle();
      a.canvas.change('shared', { strokeColor: '#e03131' });
      b.canvas.change('shared', { strokeColor: '#1971c2' });
      await settle();
      expectSame(a, b);
      expect(a.canvas.get('shared')!.strokeColor).toBe(b.canvas.get('shared')!.strokeColor);
    });

    it('別人的更新套進畫布之後不會再送出去', async () => {
      const [a, b] = join(2);
      a.canvas.draw(rect('x'));
      await settle();
      a.canvas.change('x', { x: 50 });
      await settle();
      expect(b.canvas.get('x')!.x).toBe(50);
      expect(b.pushes).toEqual([]);
      expect(a.pushes.flat().map((el) => el.version)).toHaveLength(2);
    });

    it('三個人各改很多次，送達時間不一、同一則重複送到、途中斷線 → 最後全部相同', async () => {
      let seed = 20261225;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)];
      server.delay = () => 1 + random() * 400;
      server.copies = () => 1 + Math.floor(random() * 3);
      const people = join(3);
      for (let step = 0; step < 240; step++) {
        const person = pick(people);
        const ids = person.canvas.visible();
        const dice = random();
        if (dice < 0.35 || ids.length === 0) person.canvas.draw(rect(`el-${step}`, { x: step }));
        else if (dice < 0.8) person.canvas.change(pick(ids), { x: Math.floor(random() * 500) });
        else if (dice < 0.92) person.canvas.erase(pick(ids));
        else if (person.state.online) person.disconnect();
        else person.connect();
        await settle(random() * 120);
      }
      for (const person of people) if (!person.state.online) person.connect();
      await settle(20_000);
      expect(people[0].canvas.visible().length).toBeGreaterThan(20);
      expectSame(...people);
    });

    it('打字途中別人動了同一個文字框 → 打完留下自己的字，兩邊一致', async () => {
      const [a, b] = join(2);
      a.canvas.draw(text('note', '會議'));
      await settle();
      a.canvas.active.add('note');
      for (let i = 0; i < 6; i++) b.canvas.change('note', { x: i * 10 });
      await settle();
      expect(a.canvas.get('note')!.x).toBe(0); // 還在打字，不換掉
      a.canvas.change('note', { text: '會議記錄', originalText: '會議記錄' });
      a.canvas.active.clear();
      a.sync.changed();
      await settle();
      expect(b.canvas.get('note')).toMatchObject({ text: '會議記錄' });
      expectSame(a, b);
    });

    it('只是點進去、沒有改就離開 → 照收別人的版本', async () => {
      const [a, b] = join(2);
      a.canvas.draw(text('note', '會議'));
      await settle();
      a.canvas.active.add('note');
      b.canvas.change('note', { x: 80 });
      await settle();
      a.canvas.active.clear();
      a.sync.changed();
      await settle();
      expect(a.canvas.get('note')).toMatchObject({ x: 80, text: '會議' });
      expectSame(a, b);
    });
  });

  describe('不該送、不該丟的', () => {
    it('剛按下還沒拉出大小、還沒打字的先不送；有內容了才送', async () => {
      const [a, b] = join(2);
      a.canvas.draw(rect('dot', { width: 0, height: 0 }), text('empty', ''));
      await settle();
      expect(a.pushes).toEqual([]);
      expect(a.state.pending).toBe(false);
      a.canvas.change('dot', { width: 40, height: 40 });
      a.canvas.change('empty', { text: '有字了', originalText: '有字了' });
      await settle();
      expect(b.canvas.visible().sort()).toEqual(['dot', 'empty']);
    });

    it('拉出大小後又縮回去放開（畫布直接拿掉、不留刪除標記）→ 別人那邊也消失', async () => {
      const [a, b] = join(2);
      a.canvas.draw(rect('ghost'));
      await settle();
      expect(b.canvas.visible()).toEqual(['ghost']);
      a.canvas.change('ghost', { width: 0, height: 0 });
      a.canvas.replace(a.canvas.scene.filter((el) => el.id !== 'ghost'));
      await settle();
      expect(b.canvas.visible()).toEqual([]);
      expectSame(a, b);
    });

    it('整個場景被換掉（拖進一個檔案）→ 原本的放回來，檔案裡的加進去', async () => {
      const [a, b] = join(2);
      a.canvas.draw(rect('mine', { index: 'a0' }));
      b.canvas.draw(rect('theirs', { index: 'a1' }));
      await settle();
      a.canvas.draw(rect('not-sent-yet', { index: 'a2' }));
      a.sync.flush(); // 看過了，但還沒送到
      a.canvas.replace([]);
      a.canvas.draw(rect('from-file', { index: 'a3' }));
      await settle();
      expect(a.canvas.visible().sort()).toEqual(['from-file', 'mine', 'not-sent-yet', 'theirs']);
      expectSame(a, b);
    });

    it('一次很多內容會分批，單則不超過 400 KB；一個就超過的自己一則', async () => {
      const [a, b] = join(2);
      const long = '字'.repeat(60_000); // 一個約 180 KB
      a.canvas.draw(...Array.from({ length: 5 }, (_, i) => text(`t${i}`, long)), text('huge', '字'.repeat(200_000)));
      await settle();
      const sizes = a.pushes.map((batch) => new TextEncoder().encode(JSON.stringify(batch)).length);
      expect(a.pushes.length).toBeGreaterThan(2);
      a.pushes.forEach((batch, i) => expect(batch.length === 1 || sizes[i] < 420_000).toBe(true));
      expectSame(a, b);
    });
  });

  describe('連線狀況不好', () => {
    it('有人刪掉、另一個離線的人回來 → 刪掉的不會復活，離線時畫的會補上', async () => {
      const [a, b] = join(2);
      a.canvas.draw(rect('deleted'), rect('kept'));
      await settle();
      b.disconnect();
      expect(b.state.online).toBe(false);
      a.canvas.erase('deleted');
      b.canvas.draw(rect('drawn-offline'));
      await settle();
      expect(b.state.pending).toBe(true);
      expect(b.unsent).toEqual(['drawn-offline']);
      b.connect();
      await settle();
      expect(a.canvas.visible()).toEqual(['kept', 'drawn-offline']);
      expect(b.unsent).toEqual([]);
      expectSame(a, b);
    });

    it('離線超過一天，刪除標記也清掉了 → 沒改過的跟著刪掉，自己改過或新畫的補上去', async () => {
      const [a, b] = join(2);
      a.canvas.draw(rect('purged'), rect('edited'), rect('kept'));
      await settle();
      b.disconnect();
      b.canvas.change('edited', { x: 9 });
      b.canvas.draw(rect('new'));
      await settle();
      server.elements.delete('purged');
      server.elements.delete('edited');
      a.disconnect();
      b.connect(25 * 3600_000);
      await settle();
      expect([...server.elements.values()].filter((el) => !el.isDeleted).map((el) => el.id).sort()).toEqual(['edited', 'kept', 'new']);
      expect(b.canvas.visible().sort()).toEqual(['edited', 'kept', 'new']);
    });

    it('後端當掉、丟了最後幾秒的內容 → 重連後由畫布補回去', async () => {
      const [a] = join(1);
      a.canvas.draw(rect('saved'), rect('lost'));
      await settle();
      expect(server.elements.has('lost')).toBe(true);
      a.disconnect();
      server.elements.delete('lost');
      a.connect(5_000);
      await settle();
      expect(server.elements.has('lost')).toBe(true);
      expectSame(a);
    });

    it('加入的回應還沒到就先收到更新 → 不會漏', async () => {
      const a = new Person(server);
      a.sync.receive([rect('early', { index: 'a1' })]);
      a.connect();
      await settle();
      expect(a.canvas.visible()).toEqual(['early']);
    });

    it('送出途中斷線，伺服器其實收到了 → 重連後不會重複、也不會掉', async () => {
      const [a, b] = join(2);
      server.delay = () => 100;
      a.canvas.draw(rect('x'));
      await settle(150); // 送到伺服器了，回應還在路上
      expect(server.elements.has('x')).toBe(true);
      a.disconnect();
      a.canvas.change('x', { x: 30 });
      a.connect();
      await settle();
      expect(b.canvas.get('x')!.x).toBe(30);
      expectSame(a, b);
    });
  });

  describe('送出與重試', () => {
    it('連續的改動合成一次送；同時只有一則在路上，途中的改動接著補送', async () => {
      const [a] = join(1);
      const finish: (() => void)[] = [];
      a.answer = () => new Promise((resolve) => finish.push(() => resolve({})));
      a.canvas.draw(rect('x'));
      a.canvas.change('x', { x: 1 });
      a.canvas.change('x', { x: 2 });
      await settle();
      expect(a.pushes).toHaveLength(1);
      a.canvas.change('x', { x: 3 });
      await settle();
      expect(a.pushes).toHaveLength(1);
      finish[0]();
      await settle();
      expect(a.pushes).toHaveLength(2);
      expect(a.pushes[1]).toMatchObject([{ id: 'x', x: 3 }]);
      expect(a.state.pending).toBe(true);
      finish[1]();
      await settle();
      expect(a.state.pending).toBe(false);
    });

    it('送失敗 → 改動留著，1、2、4 秒…後重試，成功後恢復正常', async () => {
      const [a, b] = join(2);
      const working = a.answer;
      a.answer = () => Promise.reject(new Error('server error'));
      a.canvas.draw(rect('x'));
      await settle(100);
      expect(a.pushes).toHaveLength(1);
      await settle(1_000);
      expect(a.pushes).toHaveLength(2);
      await settle(1_900);
      expect(a.pushes).toHaveLength(2);
      expect(a.state.pending).toBe(true);
      a.answer = working;
      await settle(200);
      expect(a.pushes).toHaveLength(3);
      expect(b.canvas.visible()).toEqual(['x']);
      expect(a.state.pending).toBe(false);
    });

    it('伺服器不收的 → 不一直重送，回報是哪一個；改過之後再送一次', async () => {
      const [a] = join(1);
      const working = a.answer;
      a.answer = async () => ({ refused: [{ id: 'big', reason: 'too_large' }] });
      a.canvas.draw(rect('big'), rect('fine'));
      await settle(60_000);
      expect(a.pushes).toHaveLength(1);
      expect([...a.state.refused]).toEqual([['big', 'too_large']]);
      expect(a.state.pending).toBe(false);
      expect(a.unsent).toEqual(['big']); // 這台裝置要留著
      a.answer = working;
      a.canvas.change('big', { width: 10 });
      await settle();
      expect(a.pushes).toHaveLength(2);
      expect(a.state.refused.size).toBe(0);
      expect(server.elements.has('big')).toBe(true);
    });

    it('要離開時馬上送，不等合併的時間；還在路上的也算沒送到', async () => {
      const [a] = join(1);
      expect(a.sync.flush()).toEqual([]);
      expect(a.pushes).toHaveLength(0);
      a.canvas.draw(rect('x'));
      expect(a.sync.flush().map((el) => el.id)).toEqual(['x']);
      expect(a.pushes).toHaveLength(1);
      expect(a.sync.flush().map((el) => el.id)).toEqual(['x']);
      expect(a.pushes).toHaveLength(1);
      await settle(50);
      expect(a.sync.flush()).toEqual([]);
    });

    it('關掉之後不再動作', async () => {
      const [a] = join(1);
      a.answer = () => Promise.reject(new Error('down'));
      a.canvas.draw(rect('x'));
      await settle(100);
      a.sync.dispose();
      a.canvas.change('x', { x: 1 });
      await settle(60_000);
      expect(a.pushes).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
