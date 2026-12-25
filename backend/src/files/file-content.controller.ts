import { pipeline } from 'stream/promises';
import {
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Clock } from '../common/clock';
import { PrismaService } from '../common/prisma.service';
import { filePathOf } from '../storage/file-presenter';
import { StorageService } from '../storage/storage.service';
import { UrlSigner } from '../storage/url-signer';
import { contentDisposition, howToServe, legacyObjectKey, parseRange } from './file-content';

/**
 * 檔案內容。圖片標籤與下載連結帶不了登入標頭，所以不檢查登入，只看網址上的簽章；
 * 簽章是 FilePresenter 在確認對方看得到檔案之後才給的。
 *
 * 不計入速率限制：打開一個圖片很多的頻道，一次就會送出幾十個請求。
 */
@ApiTags('檔案')
@Controller('files')
@SkipThrottle({ short: true, default: true })
export class FileContentController {
  private readonly logger = new Logger(FileContentController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly signer: UrlSigner,
    private readonly clock: Clock,
  ) {}

  @Get(':id/content')
  @ApiOperation({ summary: '檔案內容（不用登入，看簽章；download=1 強制下載；支援 Range）' })
  async content(
    @Param('id') id: string,
    @Query('exp') exp: string,
    @Query('sig') sig: string,
    @Query('download') download: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!this.signer.verify(filePathOf(id), exp, sig)) throw new ForbiddenException('連結無效或已過期');

    const file = await this.prisma.file.findUnique({ where: { id } });
    if (!file || file.deletedAt) throw new NotFoundException('檔案不存在');
    const key = file.objectKey ?? legacyObjectKey(file.url, this.storage.bucket);
    if (!key) throw new NotFoundException('檔案不存在');

    const range = parseRange(req.headers.range, file.fileSize);
    if (range === 'unsatisfiable') {
      res.setHeader('Content-Range', `bytes */${file.fileSize}`);
      throw new HttpException('要求的範圍超出檔案大小', HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
    }
    const part = range && { start: range.start, length: range.end - range.start + 1 };
    const { contentType, inline } = howToServe(file.fileType, file.fileName);
    const disposition = contentDisposition(inline && download !== '1' ? 'inline' : 'attachment', file.fileName);
    const maxAge = Math.max(Number(exp) - Math.ceil(this.clock.now().getTime() / 1000), 0);

    const object = await this.storage.get(key, part ?? undefined);
    if (!object) throw new NotFoundException('檔案不存在');
    // 從這裡開始串流已經打開，不可以再丟錯，不然沒有人關它
    res.status(range ? HttpStatus.PARTIAL_CONTENT : HttpStatus.OK);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', disposition);
    res.setHeader('Content-Length', part ? part.length : object.size);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', `private, max-age=${maxAge}`);
    if (range) res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.fileSize}`);

    if (req.method === 'HEAD') {
      object.stream.destroy();
      res.end();
      return;
    }
    try {
      // 任一邊中斷，pipeline 都會把另一邊關掉：客戶端斷線時不會漏掉串流，儲存端壞掉時客戶端看得出沒傳完
      await pipeline(object.stream, res);
    } catch (err) {
      // 關分頁、取消下載、影片跳著看都會走到這裡，不是錯誤；標頭已經送出，也不能再回錯誤內容
      if ((err as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
        this.logger.warn(`檔案 ${id} 傳到一半中斷：${(err as Error).message}`);
      }
    }
  }
}
