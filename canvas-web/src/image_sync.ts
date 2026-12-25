import type { BinaryFileData, BinaryFiles } from '@excalidraw/excalidraw/types';
import { ApiError } from './api';
import type { Element } from './elements';

export interface ImageSyncOptions {
  elements(): readonly Element[];
  /** 畫布手上有內容的圖片。 */
  files(): BinaryFiles;
  addFiles(files: BinaryFileData[]): void;
  upload(file: BinaryFileData): Promise<unknown>;
  download(fileId: string): Promise<BinaryFileData>;
  /** 上傳完成：把用到這張圖的元素標成已儲存，別人的畫布會馬上來拿。 */
  onUploaded(fileId: string): void;
  onState(state: { uploading: boolean; refused: ReadonlySet<string> }): void;
}

interface Job {
  kind: 'upload' | 'download';
  attempts: number;
  /** 等著重試。 */
  timer?: ReturnType<typeof setTimeout>;
  /** 對方已經標成上傳完成。 */
  announced: boolean;
}

const MAX_PARALLEL = 4;
const RETRY_MAX_MS = 30_000;

/**
 * 畫布裡的圖片。元素只帶圖片的 id，內容另外上傳到這個白板的儲存空間。
 *
 * 不看元素上的 `status`：從別的白板貼過來的圖片已經標成「已儲存」，但這個白板並沒有那張圖。
 */
export class ImageSync {
  /** 確定這個白板已經有的圖片（上傳過或下載過）。 */
  private readonly stored = new Set<string>();
  private readonly refused = new Set<string>();
  private readonly jobs = new Map<string, Job>();
  private running = 0;
  private readonly queue: (() => void)[] = [];
  private disposed = false;

  constructor(private readonly options: ImageSyncOptions) {}

  /** 畫布有變動時呼叫：缺的去拿，還沒上傳的上傳。 */
  check(): void {
    if (this.disposed) return;
    const files = this.options.files();
    const used = new Set<string>();
    for (const el of this.options.elements()) {
      if (el.type !== 'image' || el.isDeleted || !el.fileId) continue;
      const id: string = el.fileId;
      used.add(id);
      const job = this.jobs.get(id);
      if (job) {
        if (job.kind === 'download' && !job.announced && el.status === 'saved') this.hurry(id, job);
      } else if (!files[id]) {
        this.start(id, 'download', el.status === 'saved');
      } else if (!this.stored.has(id) && !this.refused.has(id)) {
        this.start(id, 'upload', false);
      }
    }
    // 圖片已經從畫布上拿掉，不用再試
    for (const [id, job] of this.jobs) {
      if (used.has(id) || !job.timer) continue;
      clearTimeout(job.timer);
      this.jobs.delete(id);
    }
    this.report();
  }

  dispose(): void {
    this.disposed = true;
    for (const job of this.jobs.values()) clearTimeout(job.timer);
    this.jobs.clear();
    this.queue.length = 0;
  }

  private start(id: string, kind: Job['kind'], announced: boolean): void {
    const job: Job = { kind, attempts: 0, announced };
    this.jobs.set(id, job);
    this.enqueue(id, job);
  }

  /** 別人剛上傳完，不等下一次重試。 */
  private hurry(id: string, job: Job): void {
    job.announced = true;
    job.attempts = 0;
    if (!job.timer) return;
    clearTimeout(job.timer);
    job.timer = undefined;
    this.enqueue(id, job);
  }

  private enqueue(id: string, job: Job): void {
    this.queue.push(() => void this.run(id, job));
    this.next();
  }

  private next(): void {
    while (this.running < MAX_PARALLEL && this.queue.length > 0) {
      this.running++;
      this.queue.shift()!();
    }
  }

  private async run(id: string, job: Job): Promise<void> {
    try {
      if (job.kind === 'upload') {
        await this.options.upload(this.options.files()[id]);
        this.finish(id);
        if (!this.disposed) this.options.onUploaded(id);
      } else {
        const file = await this.options.download(id);
        this.finish(id);
        if (!this.disposed) this.options.addFiles([file]);
      }
    } catch (err) {
      if (this.disposed) return;
      if (job.kind === 'upload' && err instanceof ApiError && err.refused) {
        this.refused.add(id);
        this.jobs.delete(id);
      } else {
        // 下載時 404 通常是對方還在上傳
        const wait = Math.min(1_000 * 2 ** job.attempts++, RETRY_MAX_MS);
        job.timer = setTimeout(() => {
          job.timer = undefined;
          this.enqueue(id, job);
        }, wait);
      }
    } finally {
      this.running--;
      this.next();
      if (!this.disposed) this.report();
    }
  }

  private finish(id: string): void {
    this.stored.add(id);
    this.jobs.delete(id);
  }

  private report(): void {
    const uploading = [...this.jobs.values()].some((job) => job.kind === 'upload');
    this.options.onState({ uploading, refused: this.refused });
  }
}
