import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { File as FileRow, Prisma } from '@prisma/client';
import { ChannelAccessService } from '../channels/channel-access.service';
import { lockChannels } from '../channels/channel-tx';
import { apiError } from '../common/api-error';
import { LOCKED_TX_OPTIONS } from '../common/identity-lock';
import { PrismaService } from '../common/prisma.service';
import { MessagePresenter, messageSelect } from '../messages/message-presenter';
import { MessageDto } from '../messages/message.types';
import { RealtimeService } from '../realtime/realtime.service';
import { cleanQuery, likeLiteral } from '../search/like';
import { FileDto, FilePresenter } from '../storage/file-presenter';
import { StorageService } from '../storage/storage.service';
import { channelDisplayName, channelLabelSelect } from './channel-label';
import { cleanFileName, legacyObjectKey } from './file-content';

export type FileCategory = 'all' | 'image' | 'pdf' | 'doc' | 'video' | 'audio' | 'other';

/** 上傳時要放在哪裡；都沒給就是放進檔案庫，整個工作空間看得到。 */
export interface UploadTarget {
  /** 給了就只有看得到這個頻道的人能看；上傳的人要能在這個頻道發言。 */
  channelId?: string;
  taskId?: string;
  folderPath?: string;
}

/** 聊天附件上傳之後多久還沒附到訊息上，就當成沒送出、收掉。 */
export const UNSENT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/** 檔案庫（browse）的一筆。 */
export interface FileLibraryItem extends FileDto {
  uploader: { id: string; username: string; displayName: string; avatarUrl: string | null };
  channel: { id: string; displayName: string } | null;
}

/**
 * 檔案的權限與資料。內容本身（簽章網址）在 FileContentController。
 *
 * 看得到一個檔案 = 是工作空間成員，而且檔案沒有指定頻道、或看得到那個頻道。
 * 回給客戶端的一律是 FileDto；它的網址不再檢查身分，所以只能替呼叫者看得到的檔案產生。
 */
@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly channels: ChannelAccessService,
    private readonly storage: StorageService,
    private readonly presenter: FilePresenter,
    private readonly messages: MessagePresenter,
    // 只載入檔案模組的地方（例如任務的測試）沒有即時服務；正式環境一定有
    @Optional() @Inject(RealtimeService) private readonly realtime: RealtimeService | null,
  ) {}

  // ─────────── 上傳 ───────────

  /** 使用者上傳檔案。 */
  async saveUpload(
    userId: string,
    workspaceId: string,
    file: Express.Multer.File | undefined,
    target: UploadTarget = {},
  ): Promise<FileDto> {
    await this.assertMember(userId, workspaceId);
    if (!file) throw new BadRequestException('沒有收到檔案');
    if (target.channelId) {
      const { channel } = await this.channels.assertCanPost(userId, target.channelId);
      if (channel.workspaceId !== workspaceId) throw new ForbiddenException('頻道不屬於此工作空間');
    }
    if (target.taskId) await this.assertTaskInWorkspace(target.taskId, workspaceId);
    return this.store(userId, workspaceId, file, {
      channelId: target.channelId || null,
      taskId: target.taskId || null,
      folderPath: this.normalizeFolderPath(target.folderPath),
    });
  }

  /** 先存物件再寫資料列；資料列寫不進去就把物件收回來。物件路徑不放原始檔名。 */
  private async store(
    userId: string,
    workspaceId: string,
    file: Express.Multer.File,
    extra: Pick<Prisma.FileUncheckedCreateInput, 'channelId' | 'taskId' | 'folderPath'>,
  ): Promise<FileDto> {
    const id = randomUUID();
    const objectKey = `${workspaceId}/${id}`;
    await this.storage.put(objectKey, file.buffer, file.mimetype);
    try {
      const row = await this.prisma.file.create({
        data: {
          id,
          workspaceId,
          uploaderId: userId,
          fileName: cleanFileName(file.originalname),
          fileType: file.mimetype,
          fileSize: file.size,
          url: '',
          objectKey,
          ...extra,
        },
      });
      return this.presenter.toDto(row);
    } catch (err) {
      await this.removeObject(objectKey);
      throw err;
    }
  }

  // ─────────── 查詢 ───────────

  async findById(userId: string, id: string): Promise<FileDto> {
    return this.presenter.toDto(await this.findVisible(userId, id));
  }

  async findByWorkspace(userId: string, workspaceId: string): Promise<FileDto[]> {
    const rows = await this.prisma.file.findMany({
      where: await this.visibleWhere(userId, workspaceId),
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((row) => this.presenter.toDto(row));
  }

  /** 全域搜尋用：檔名含有這段字的檔案，新到舊。 */
  async searchByName(userId: string, workspaceId: string, text: string, limit: number): Promise<FileDto[]> {
    const rows = await this.prisma.file.findMany({
      where: { AND: [await this.visibleWhere(userId, workspaceId), this.nameContains(text)] },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((row) => this.presenter.toDto(row));
  }

  /** 任務的附件，只列呼叫者看得到的；不是工作空間成員就一個都沒有。 */
  async listForTask(userId: string, workspaceId: string, taskId: string): Promise<FileDto[]> {
    if (!(await this.roleIn(userId, workspaceId))) return [];
    const rows = await this.prisma.file.findMany({
      where: { AND: [await this.visibleWhere(userId, workspaceId), { taskId }] },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => this.presenter.toDto(row));
  }

  /// 回傳看得到的檔案用到的所有資料夾路徑（包含「含子資料夾」的前綴）。
  /// 例：檔案 A 在 `work/2026/Q2` → 回傳 `['work', 'work/2026', 'work/2026/Q2']`。
  async listFolders(userId: string, workspaceId: string): Promise<string[]> {
    const rows = await this.prisma.file.findMany({
      where: { AND: [await this.visibleWhere(userId, workspaceId), { folderPath: { not: null } }] },
      select: { folderPath: true },
      distinct: ['folderPath'],
    });
    const all = new Set<string>();
    for (const r of rows) {
      const p = r.folderPath;
      if (!p) continue;
      const segments = p.split('/');
      for (let i = 1; i <= segments.length; i++) {
        all.add(segments.slice(0, i).join('/'));
      }
    }
    return Array.from(all).sort();
  }

  /**
   * 檔案庫頁面專用查詢：支援類別篩選、檔名搜尋、分頁。
   *
   * type 分類規則（用 `fileType` 即 MIME 做粗分）：
   *   - `image`: image/*
   *   - `pdf`: application/pdf
   *   - `doc`: 文件類（Office、csv、tsv、純文字、markdown、rtf、odf 系列）
   *   - `video`: video/*
   *   - `audio`: audio/*
   *   - `other`: 以上都不是
   *   - `all` / 未指定：全部
   */
  async browse(
    userId: string,
    workspaceId: string,
    opts: {
      type?: FileCategory;
      search?: string;
      limit?: number;
      offset?: number;
      /** 資料夾篩選：undefined = 忽略；"" = 根（folderPath IS NULL）；
       *  其它字串 = 此資料夾及子資料夾（前綴比對）。 */
      folderPath?: string;
    } = {},
  ): Promise<{ items: FileLibraryItem[]; total: number; limit: number; offset: number }> {
    const limit = Math.min(Math.max(opts.limit || 50, 1), 200);
    const offset = Math.max(opts.offset || 0, 0);
    const q = cleanQuery(opts.search ?? '');

    // 每個條件各自可能有 OR，一律用 AND 疊起來，不要攤平在同一層互相蓋掉
    const where: Prisma.FileWhereInput = {
      AND: [
        await this.visibleWhere(userId, workspaceId),
        this.inCategory(opts.type),
        opts.folderPath === undefined ? {} : this.inFolder(opts.folderPath),
        q ? this.nameContains(q) : {},
      ],
    };

    const [rows, total] = await Promise.all([
      this.prisma.file.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          uploader: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
          channel: { select: channelLabelSelect(userId) },
        },
      }),
      this.prisma.file.count({ where }),
    ]);

    const items = rows.map((row) => ({
      ...this.presenter.toDto(row),
      uploader: row.uploader,
      channel: row.channel && { id: row.channel.id, displayName: channelDisplayName(row.channel) },
    }));
    return { items, total, limit, offset };
  }

  // ─────────── 移動與刪除 ───────────

  async moveToFolder(userId: string, id: string, folderPath: string | null): Promise<FileDto> {
    await this.findVisible(userId, id);
    const row = await this.prisma.file.update({
      where: { id },
      data: { folderPath: this.normalizeFolderPath(folderPath) },
    });
    return this.presenter.toDto(row);
  }

  /** 上傳者本人，或工作空間 owner／admin；兩種都要看得到這個檔案。 */
  async delete(userId: string, id: string): Promise<FileDto> {
    const file = await this.findVisible(userId, id);
    if (file.uploaderId !== userId) {
      const role = await this.assertMember(userId, file.workspaceId);
      if (role !== 'owner' && role !== 'admin') {
        throw new ForbiddenException('只有上傳者或工作空間管理員可以刪除檔案');
      }
    }
    const { row, message } = file.messageId
      ? await this.detach(file.id, file.messageId)
      : { row: await this.prisma.file.update({ where: { id }, data: { deletedAt: new Date() } }), message: null };
    // 訊息少了一個附件：別人的畫面要跟著更新，不然會留著一個打不開的檔案
    if (message) this.realtime?.toChannel(message.channelId, 'messageUpdated', message);
    const key = file.objectKey ?? legacyObjectKey(file.url, this.storage.bucket);
    if (key) await this.removeObject(key);
    return this.presenter.toDto(row);
  }

  /**
   * 刪掉訊息上的一個附件，回傳少了它之後的訊息。跟訊息的編輯、刪除一樣先鎖頻道。
   * 訊息只剩這個附件、又沒有文字的話不給刪：刪了會留下一則空白訊息，要刪就刪整則訊息。
   */
  private async detach(id: string, messageId: string): Promise<{ row: FileRow; message: MessageDto | null }> {
    return this.prisma.$transaction(async (tx) => {
      const found = await tx.message.findUnique({ where: { id: messageId }, select: { channelId: true } });
      if (found) await lockChannels(tx, [found.channelId]);
      const before = await tx.message.findUnique({ where: { id: messageId }, select: messageSelect });
      // 鎖住之前已經被別人刪掉了（單獨刪，或跟著訊息一起刪）
      if (!before?.files.some((f) => f.id === id)) throw new NotFoundException('檔案不存在');
      if (!before.deletedAt && !before.content && before.type !== 'whiteboard' && before.files.length === 1) {
        throw apiError(HttpStatus.BAD_REQUEST, 'file_in_use', '這是訊息裡唯一的內容，請直接刪除那則訊息');
      }
      const row = await tx.file.update({ where: { id }, data: { deletedAt: new Date() } });
      if (before.deletedAt) return { row, message: null };
      const after = await tx.message.findUniqueOrThrow({ where: { id: messageId }, select: messageSelect });
      return { row, message: this.messages.toDto(after) };
    }, LOCKED_TX_OPTIONS);
  }

  /**
   * 收掉沒送出的聊天附件：選了檔案就會先上傳到頻道，訊息後來沒送出（關掉分頁、登出）就一直留在檔案庫。
   * 超過 `UNSENT_UPLOAD_TTL_MS` 還沒附到訊息上的就軟刪除並清掉物件；回傳收掉幾個。
   * 直接傳進檔案庫（沒有頻道）、任務附件、整理進資料夾的都不算。
   */
  async sweepUnsentUploads(now: Date): Promise<number> {
    // 一句條件更新：同時有訊息要附上這個檔案的話，只有一邊成立
    const rows = await this.prisma.file.updateManyAndReturn({
      where: {
        channelId: { not: null },
        messageId: null,
        taskId: null,
        folderPath: null,
        internal: false,
        deletedAt: null,
        createdAt: { lt: new Date(now.getTime() - UNSENT_UPLOAD_TTL_MS) },
      },
      data: { deletedAt: now },
      select: { objectKey: true, url: true },
    });
    for (const row of rows) {
      const key = row.objectKey ?? legacyObjectKey(row.url, this.storage.bucket);
      if (key) await this.removeObject(key);
    }
    return rows.length;
  }

  // ─────────── 權限 ───────────

  /**
   * 「這個人在這個工作空間看得到的檔案」的唯一條件：列表、資料夾、單筆、移動、刪除、搜尋、任務附件
   * 都從這裡拿，不要各自再寫一套。檔案表沒有連到成員，所以成員身分在這裡先查，不是成員就 403。
   */
  private async visibleWhere(userId: string, workspaceId: string): Promise<Prisma.FileWhereInput> {
    await this.assertMember(userId, workspaceId);
    return {
      workspaceId,
      deletedAt: null,
      internal: false,
      OR: [{ channelId: null }, { channel: this.channels.readableWhere(userId) }],
    };
  }

  /**
   * 別的功能要引用檔案（例如資料庫的檔案欄位）時用：每一個都要是這個人在這個工作空間看得到的。
   * 不存在、已刪除、在別的工作空間、在看不到的頻道裡，回的都是同一個錯，不透露是哪一種。
   */
  async assertVisible(userId: string, workspaceId: string, fileIds: string[]): Promise<void> {
    const ids = [...new Set(fileIds)];
    if (ids.length === 0) return;
    const visible = await this.prisma.file.count({
      where: { AND: [await this.visibleWhere(userId, workspaceId), { id: { in: ids } }] },
    });
    if (visible !== ids.length) throw new BadRequestException('部分檔案不存在或已刪除');
  }

  /** 單筆：不存在、已刪除、在看不到的頻道裡，都回 404（不透露有這個檔案）；不是工作空間成員回 403。 */
  private async findVisible(userId: string, id: string): Promise<FileRow> {
    const target = await this.prisma.file.findUnique({ where: { id }, select: { workspaceId: true } });
    if (!target) throw new NotFoundException('檔案不存在');
    const file = await this.prisma.file.findFirst({
      where: { AND: [await this.visibleWhere(userId, target.workspaceId), { id }] },
    });
    if (!file) throw new NotFoundException('檔案不存在');
    return file;
  }

  private async roleIn(userId: string, workspaceId: string): Promise<string | null> {
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { role: true },
    });
    return member?.role ?? null;
  }

  /** 呼叫者必須是該工作空間成員，否則 403；沒帶 workspaceId 回 400。回傳他的角色。 */
  private async assertMember(userId: string, workspaceId: string): Promise<string> {
    if (!workspaceId) throw new BadRequestException('缺少 workspaceId');
    const role = await this.roleIn(userId, workspaceId);
    if (!role) throw new ForbiddenException('非此工作空間成員');
    return role;
  }

  /** 任務必須屬於同一個工作空間，否則 403；不存在也回 403（不透露別的工作空間有什麼）。 */
  private async assertTaskInWorkspace(taskId: string, workspaceId: string): Promise<void> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { project: { select: { workspaceId: true } } },
    });
    if (task?.project?.workspaceId !== workspaceId) throw new ForbiddenException('任務不屬於此工作空間');
  }

  // ─────────── 查詢條件與小工具 ───────────

  private nameContains(text: string): Prisma.FileWhereInput {
    return { fileName: { contains: likeLiteral(text), mode: 'insensitive' } };
  }

  private inFolder(raw: string): Prisma.FileWhereInput {
    const folder = this.normalizeFolderPath(raw);
    if (folder === null) return { folderPath: null };
    // 此資料夾或其子資料夾：精確等於 `folder`，或以 `folder/` 開頭。
    return { OR: [{ folderPath: folder }, { folderPath: { startsWith: likeLiteral(`${folder}/`) } }] };
  }

  private inCategory(type?: FileCategory): Prisma.FileWhereInput {
    const image: Prisma.FileWhereInput = { fileType: { startsWith: 'image/' } };
    const video: Prisma.FileWhereInput = { fileType: { startsWith: 'video/' } };
    const audio: Prisma.FileWhereInput = { fileType: { startsWith: 'audio/' } };
    const pdf: Prisma.FileWhereInput = { fileType: 'application/pdf' };
    const doc: Prisma.FileWhereInput = {
      OR: [
        { fileType: { startsWith: 'text/' } },
        // Office 系列
        { fileType: { contains: 'officedocument' } },
        { fileType: { contains: 'msword' } },
        { fileType: { contains: 'ms-excel' } },
        { fileType: { contains: 'ms-powerpoint' } },
        { fileType: { contains: 'opendocument' } },
        { fileType: 'application/rtf' },
      ],
    };
    switch (type) {
      case 'image':
        return image;
      case 'video':
        return video;
      case 'audio':
        return audio;
      case 'pdf':
        return pdf;
      case 'doc':
        return doc;
      case 'other':
        return { NOT: { OR: [image, video, audio, pdf, doc] } };
      default:
        return {};
    }
  }

  /// 正規化資料夾路徑：去首尾 `/`、折疊連續 `/`、trim。空字串視為 null（根目錄）。
  private normalizeFolderPath(raw?: string | null): string | null {
    if (typeof raw !== 'string') return null;
    const cleaned = raw
      .replace(/[\p{Cc}\p{Cs}]/gu, '')
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/+/g, '/');
    return cleaned.length > 0 ? cleaned : null;
  }

  /** 物件刪不掉不擋使用者的操作：資料列已經決定看不看得到，留下的物件只是佔空間。 */
  private async removeObject(key: string): Promise<void> {
    try {
      await this.storage.remove(key);
    } catch (err) {
      this.logger.warn(`物件刪除失敗（${key}）：${(err as Error).message}`);
    }
  }
}
