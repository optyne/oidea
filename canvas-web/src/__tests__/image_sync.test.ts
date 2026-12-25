import type { BinaryFileData, BinaryFiles } from '@excalidraw/excalidraw/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import type { Element } from '../elements';
import { ImageSync } from '../image_sync';
import { rect } from '../testing/elements';

const image = (fileId: string, over: object = {}): Element =>
  rect(`el-${fileId}`, { type: 'image', fileId, status: 'pending', scale: [1, 1], ...over });
const file = (id: string) =>
  ({ id, mimeType: 'image/png', dataURL: `data:image/png;base64,${id}`, created: 1 }) as unknown as BinaryFileData;

describe('ImageSync（畫布裡的圖片）', () => {
  let elements: Element[];
  let files: BinaryFiles;
  const upload = vi.fn<(f: BinaryFileData) => Promise<unknown>>();
  const download = vi.fn<(id: string) => Promise<BinaryFileData>>();
  const onUploaded = vi.fn();
  let state: { uploading: boolean; refused: ReadonlySet<string> };
  let sync: ImageSync;

  const insert = (id: string, over?: object) => {
    files[id] = file(id);
    elements.push(image(id, over));
    sync.check();
  };
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    elements = [];
    files = {};
    upload.mockResolvedValue({});
    download.mockImplementation(async (id) => file(id));
    sync = new ImageSync({
      elements: () => elements,
      files: () => files,
      addFiles: (added) => added.forEach((f) => (files[f.id] = f)),
      upload,
      download,
      onUploaded,
      onState: (next) => (state = next),
    });
  });
  afterEach(() => {
    sync.dispose();
    vi.useRealTimers();
  });

  it('插入後上傳一次；同一張圖用很多次、畫布一直在變也不會重傳', async () => {
    insert('a');
    elements.push(image('a', { id: 'copy' }));
    sync.check();
    expect(state.uploading).toBe(true);
    await settle();
    sync.check();
    await settle();
    expect(upload.mock.calls).toEqual([[file('a')]]);
    expect(onUploaded.mock.calls).toEqual([['a']]);
    expect(state.uploading).toBe(false);
  });

  it('上傳失敗會一直重試到成功，圖片留在畫布上', async () => {
    upload.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new ApiError(503, 'down'));
    insert('a');
    await settle();
    expect(state.uploading).toBe(true);
    expect(onUploaded).not.toHaveBeenCalled();
    await settle(1_000 + 2_000);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(onUploaded).toHaveBeenCalledWith('a');
    expect(state.uploading).toBe(false);
    expect(files.a).toBeDefined();
  });

  it('伺服器不收的圖片（格式、太大）不重試，要告訴使用者', async () => {
    upload.mockRejectedValue(new ApiError(400, 'unsupported'));
    insert('a');
    await settle(120_000);
    sync.check();
    await settle(120_000);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(state).toEqual({ uploading: false, refused: new Set(['a']) });
  });

  it('別人的圖片自動出現：對方還在上傳就等，一上傳完馬上拿', async () => {
    download.mockRejectedValue(new ApiError(404, 'not yet'));
    elements.push(image('theirs'));
    sync.check();
    await settle(1_000 + 2_000 + 4_000 + 8_000);
    const waiting = download.mock.calls.length;
    download.mockImplementation(async (id) => file(id));
    elements[0] = image('theirs', { status: 'saved' });
    sync.check();
    await settle();
    expect(download).toHaveBeenCalledTimes(waiting + 1);
    expect(files.theirs).toEqual(file('theirs'));
    sync.check();
    await settle(60_000);
    expect(upload).not.toHaveBeenCalled(); // 拿來的圖不用再傳回去
  });

  it('從別的白板貼過來的圖片：雖然標成已儲存，這個白板沒有，照樣要上傳', async () => {
    insert('pasted', { status: 'saved' });
    await settle();
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('一次貼很多張，同時最多傳四張，最後全部傳完', async () => {
    const waiting: (() => void)[] = [];
    upload.mockImplementation(() => new Promise<void>((resolve) => waiting.push(resolve)));
    for (let i = 0; i < 10; i++) insert(`f${i}`);
    await settle();
    expect(upload).toHaveBeenCalledTimes(4);
    while (waiting.length > 0) {
      waiting.shift()!();
      await settle();
    }
    expect(onUploaded).toHaveBeenCalledTimes(10);
  });

  it('圖片從畫布刪掉就不再重試；復原回來會再傳', async () => {
    upload.mockRejectedValueOnce(new TypeError('offline'));
    insert('a');
    await settle();
    elements[0] = image('a', { isDeleted: true });
    sync.check();
    await settle(60_000);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(state.uploading).toBe(false);
    elements[0] = image('a');
    sync.check();
    await settle();
    expect(onUploaded).toHaveBeenCalledWith('a');
  });
});
