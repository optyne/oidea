import { Controller, Get, Post, Put, Delete, Body, Param, UseGuards, Req } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { WhiteboardService } from './whiteboard.service';
import { WhiteboardPagesService } from './whiteboard-pages.service';
import { CreateWhiteboardDto } from './dto/create-whiteboard.dto';
import { UpdateWhiteboardDto } from './dto/update-whiteboard.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

@ApiTags('白板')
@Controller('whiteboard')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class WhiteboardController {
  constructor(
    private readonly boards: WhiteboardService,
    private readonly pages: WhiteboardPagesService,
  ) {}

  @Post()
  @ApiOperation({ summary: '建立白板（連同第一頁）' })
  create(@Req() req: any, @Body() dto: CreateWhiteboardDto) {
    return this.boards.create(req.user.userId, dto);
  }

  @Get('workspace/:workspaceId')
  @ApiOperation({ summary: '工作空間的白板列表（頁數、第一頁縮圖）' })
  findByWorkspace(@Req() req: any, @Param('workspaceId') workspaceId: string) {
    return this.boards.findByWorkspace(req.user.userId, workspaceId);
  }

  @Get(':id')
  @ApiOperation({ summary: '白板詳情' })
  findById(@Req() req: any, @Param('id') id: string) {
    return this.boards.findById(req.user.userId, id);
  }

  @Put(':id')
  @ApiOperation({ summary: '改名、改說明' })
  update(@Req() req: any, @Param('id') id: string, @Body() dto: UpdateWhiteboardDto) {
    return this.boards.update(req.user.userId, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: '刪除白板（軟刪除）；正在看的人會收到 pageRemoved' })
  delete(@Req() req: any, @Param('id') id: string) {
    return this.pages.deleteBoard(req.user.userId, id);
  }
}
