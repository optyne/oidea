import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Clock } from '../common/clock';
import { PrismaService } from '../common/prisma.service';
import { StorageService, StoredObject } from '../storage/storage.service';
import { UrlSigner } from '../storage/url-signer';
import { thumbnailPathOf, thumbnailUrlOf } from './thumbnail-url';
import { WhiteboardService } from './whiteboard.service';

/** 畫布裡一張圖片的上限（解碼後）。Excalidraw 自己在插入時就會縮到 4 MB 以內。 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;

/** 畫布用的圖片檔，格式與 Excalidraw 的 BinaryFileData 相同。 */
export interface CanvasImage {
  id: string;
  mimeType: string;
  dataURL: string;
  created: number;
}

const startsWith = (body: Buffer, ...bytes: number[]) => bytes.every((b, i) => body[i] === b);
const ascii = (body: Buffer, start: number, end: number) => body.subarray(start, end).toString('latin1');

const isPng = (b: Buffer) => startsWith(b, 0x89, 0x50, 0x4e, 0x47);

/** 點陣圖的內容開頭。 */
const RASTER_SIGNATURES: ((body: Buffer) => boolean)[] = [
  isPng,
  (b) => startsWith(b, 0xff, 0xd8, 0xff), // jpeg
  (b) => ascii(b, 0, 4) === 'GIF8',
  (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP',
  (b) => ascii(b, 0, 2) === 'BM',
  (b) => startsWith(b, 0, 0, 1, 0), // ico
  (b) => ascii(b, 4, 8) === 'ftyp', // avif
];
/**
 * Excalidraw 收的點陣圖格式。宣告的格式與內容不一定相同：瀏覽器縮小 avif、ico 時輸出的是 PNG，
 * 但檔案仍標成原本的格式，所以只要求內容是其中一種圖片。
 */
const RASTER_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jfif',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/x-icon',
  'image/avif',
]);
const SVG_TYPE = 'image/svg+xml';

/** 內容真的是圖片才收。SVG 只會放進 <img> 顯示（不會執行程式），接口回的也是 JSON，不會被當成網頁打開。 */
function isImage(mimeType: string, content: Buffer): boolean {
  return mimeType === SVG_TYPE
    ? /<svg[\s>]/i.test(content.toString('utf8'))
    : RASTER_SIGNATURES.some((matches) => matches(content));
}

/** 圖片的 id 會組進物件路徑，只收不會跳出資料夾的字元（Excalidraw 用的是 SHA-1 或 nanoid）。 */
const IMAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;

const imageKeyOf = (workspaceId: string, boardId: string, fileId: string) =>
  `${workspaceId}/whiteboard/${boardId}/images/${fileId}.json`;
const thumbnailKeyOf = (workspaceId: string, boardId: string, pageId: string) =>
  `${workspaceId}/whiteboard/${boardId}/thumbnails/${pageId}.png`;

/** 畫布裡的圖片與頁面縮圖。都存在白板自己的固定路徑，不產生檔案列，不會出現在檔案庫。 */
@Injectable()
export class WhiteboardAssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly boards: WhiteboardService,
    private readonly storage: StorageService,
    private readonly signer: UrlSigner,
    private readonly clock: Clock,
  ) {}

  async saveImage(userId: string, boardId: string, fileId: string, body: unknown): Promise<{ id: string }> {
    const board = await this.boards.assertAccess(userId, boardId);
    const image = parseImage(fileId, body);
    const key = imageKeyOf(board.workspaceId, boardId, fileId);
    // id 由內容算出來，同一個 id 就是同一張圖：已經有了就不再寫，也不會被別人換掉
    const existing = await this.storage.get(key, { start: 0, length: 1 });
    if (existing) {
      existing.stream.destroy();
      return { id: fileId };
    }
    await this.storage.put(key, Buffer.from(JSON.stringify(image)), 'application/json');
    return { id: fileId };
  }

  async openImage(userId: string, boardId: string, fileId: string): Promise<StoredObject> {
    const board = await this.boards.assertAccess(userId, boardId);
    const stored = IMAGE_ID.test(fileId)
      ? await this.storage.get(imageKeyOf(board.workspaceId, boardId, fileId))
      : null;
    if (!stored) throw new NotFoundException('圖片不存在');
    return stored;
  }

  async saveThumbnail(userId: string, boardId: string, pageId: string, base64: unknown) {
    const { workspaceId } = await this.boards.assertAccess(userId, boardId);
    const page = await this.prisma.whiteboardPage.findUnique({
      where: { id: pageId },
      select: { whiteboardId: true, deletedAt: true },
    });
    if (!page || page.deletedAt || page.whiteboardId !== boardId) throw new NotFoundException('頁面不存在');
    const png = typeof base64 === 'string' ? Buffer.from(base64, 'base64') : Buffer.alloc(0);
    if (!isPng(png) || png.length > MAX_THUMBNAIL_BYTES) {
      throw new BadRequestException('縮圖必須是 2 MB 以內的 PNG');
    }
    await this.storage.put(thumbnailKeyOf(workspaceId, boardId, pageId), png, 'image/png');
    const saved = await this.prisma.whiteboardPage.update({
      where: { id: pageId },
      data: { thumbnailAt: this.clock.now() },
      select: { id: true, thumbnailAt: true, thumbnailId: true },
    });
    return { id: pageId, thumbnailUrl: thumbnailUrlOf(this.signer, boardId, saved) };
  }

  /** 不用登入：網址上的簽章證明後端發這個網址時檢查過權限。 */
  async openThumbnail(boardId: string, pageId: string, exp: unknown, sig: unknown): Promise<StoredObject> {
    if (!this.signer.verify(thumbnailPathOf(boardId, pageId), exp, sig)) {
      throw new ForbiddenException('縮圖網址無效或已過期');
    }
    const page = await this.prisma.whiteboardPage.findUnique({
      where: { id: pageId },
      select: {
        whiteboardId: true,
        deletedAt: true,
        whiteboard: { select: { workspaceId: true, deletedAt: true } },
      },
    });
    const live = page && !page.deletedAt && !page.whiteboard.deletedAt && page.whiteboardId === boardId;
    const stored = live
      ? await this.storage.get(thumbnailKeyOf(page.whiteboard.workspaceId, boardId, pageId))
      : null;
    if (!stored) throw new NotFoundException('縮圖不存在');
    return stored;
  }
}

function parseImage(fileId: string, body: unknown): CanvasImage {
  const { id, mimeType, dataURL, created } = (body ?? {}) as Record<string, unknown>;
  if (!IMAGE_ID.test(fileId) || id !== fileId) throw new BadRequestException('圖片 id 不正確');
  if (typeof mimeType !== 'string' || !(RASTER_TYPES.has(mimeType) || mimeType === SVG_TYPE)) {
    throw new BadRequestException('只接受圖片');
  }
  const prefix = `data:${mimeType};base64,`;
  if (typeof dataURL !== 'string' || !dataURL.startsWith(prefix)) throw new BadRequestException('只接受圖片');
  // 先看長度再解碼
  if (dataURL.length > prefix.length + Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
    throw new BadRequestException('圖片不可超過 5 MB');
  }
  const content = Buffer.from(dataURL.slice(prefix.length), 'base64');
  if (content.length > MAX_IMAGE_BYTES) throw new BadRequestException('圖片不可超過 5 MB');
  if (!isImage(mimeType, content)) throw new BadRequestException('只接受圖片');
  return {
    id: fileId,
    mimeType,
    dataURL: prefix + content.toString('base64'),
    created: typeof created === 'number' && Number.isFinite(created) ? created : 0,
  };
}
