import { Controller, Get, Post, Put, Patch, Delete, Body, Param, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { WhiteboardPagesService } from './whiteboard-pages.service';
import { ReorderPagesDto } from './dto/reorder-pages.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@ApiTags('白板頁面')
@Controller('whiteboard/:boardId/pages')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class WhiteboardPagesController {
  constructor(private pages: WhiteboardPagesService) {}

  @Get()
  @ApiOperation({ summary: '頁面清單（縮圖簽章網址，不含內容）；還沒有頁就補第一頁' })
  list(@Req() req: any, @Param('boardId') boardId: string) {
    return this.pages.listPages(req.user.userId, boardId);
  }

  // 注意：reorder 必須排在 :pageId 之前，避免 'reorder' 被當成 pageId 匹配
  @Patch('reorder')
  @ApiOperation({ summary: '以 orderedIds 全量重排頁面' })
  reorder(@Req() req: any, @Param('boardId') boardId: string, @Body() dto: ReorderPagesDto) {
    return this.pages.reorderPages(req.user.userId, boardId, dto.orderedIds);
  }

  @Get(':pageId')
  @ApiOperation({ summary: '單頁內容（base64）；多人畫布回正在編輯的最新內容' })
  get(@Req() req: any, @Param('boardId') boardId: string, @Param('pageId') pageId: string) {
    return this.pages.getPage(req.user.userId, boardId, pageId);
  }

  @Post()
  @ApiOperation({ summary: '新增頁（接在最後；format 預設 pencilkit）' })
  create(
    @Req() req: any,
    @Param('boardId') boardId: string,
    @Body() body: { format?: string },
  ) {
    return this.pages.createPage(req.user.userId, boardId, body?.format ?? 'pencilkit');
  }

  @Put(':pageId')
  @ApiOperation({
    summary: '存一頁：多人畫布逐元素合併（elements，或 drawing=場景 JSON 的 base64）；iPad 筆跡整份覆寫',
  })
  save(
    @Req() req: any,
    @Param('boardId') boardId: string,
    @Param('pageId') pageId: string,
    @Body() body: { drawing?: string; elements?: unknown[]; thumbnail?: string },
  ) {
    return this.pages.savePage(req.user.userId, boardId, pageId, body ?? {});
  }

  @Delete(':pageId')
  @ApiOperation({ summary: '刪除頁（軟刪除）；正在看的人會收到 pageRemoved' })
  remove(@Req() req: any, @Param('boardId') boardId: string, @Param('pageId') pageId: string) {
    return this.pages.deletePage(req.user.userId, boardId, pageId);
  }
}
