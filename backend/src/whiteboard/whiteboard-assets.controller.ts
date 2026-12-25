import { Body, Controller, Get, Param, Put, Query, Req, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { WhiteboardAssetsService } from './whiteboard-assets.service';

@ApiTags('白板圖片與縮圖')
@Controller('whiteboard/:boardId')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class WhiteboardAssetsController {
  constructor(private readonly assets: WhiteboardAssetsService) {}

  @Put('images/:fileId')
  @ApiOperation({ summary: '上傳畫布裡的圖片 { id, mimeType, dataURL, created }（5 MB 以內）' })
  saveImage(
    @Req() req: any,
    @Param('boardId') boardId: string,
    @Param('fileId') fileId: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.assets.saveImage(req.user.userId, boardId, fileId, body);
  }

  @Get('images/:fileId')
  @ApiOperation({ summary: '讀畫布裡的圖片，格式與上傳時相同' })
  async image(
    @Req() req: any,
    @Param('boardId') boardId: string,
    @Param('fileId') fileId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { stream, size } = await this.assets.openImage(req.user.userId, boardId, fileId);
    // 找到了才設快取：「還沒上傳完」的 404 被瀏覽器記住的話，之後重試永遠拿不到圖
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    return new StreamableFile(stream, { type: 'application/json', length: size });
  }

  @Put('pages/:pageId/thumbnail')
  @ApiOperation({ summary: '更新頁面縮圖 { thumbnail: base64 PNG }' })
  saveThumbnail(
    @Req() req: any,
    @Param('boardId') boardId: string,
    @Param('pageId') pageId: string,
    @Body() body: { thumbnail?: unknown },
  ) {
    return this.assets.saveThumbnail(req.user.userId, boardId, pageId, body?.thumbnail);
  }
}

/** 縮圖給圖片標籤直接用，帶不了登入標頭：只看網址上的簽章，所以跟上面需要登入的接口分開。 */
@ApiTags('白板圖片與縮圖')
@Controller('whiteboard/:boardId/pages/:pageId/thumbnail')
@SkipThrottle({ short: true, default: true })
export class WhiteboardThumbnailController {
  constructor(private readonly assets: WhiteboardAssetsService) {}

  @Get()
  @ApiOperation({ summary: '頁面縮圖（不用登入，看簽章；錯或過期 403）' })
  async thumbnail(
    @Param('boardId') boardId: string,
    @Param('pageId') pageId: string,
    @Query('exp') exp: unknown,
    @Query('sig') sig: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { stream, size } = await this.assets.openThumbnail(boardId, pageId, exp, sig);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(stream, { type: 'image/png', length: size });
  }
}
