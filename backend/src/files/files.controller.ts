import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiConsumes } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { FileUploadInterceptor } from './file-upload.interceptor';
import { FileCategory, FilesService } from './files.service';

/**
 * 所有端點都在 service 內檢查：呼叫者是檔案（或指定 workspaceId）所屬工作空間的成員，否則 403；
 * 檔案在看不到的頻道裡就當作不存在（404，列表則不列）。回傳的檔案一律是 FileDto。
 */
@ApiTags('檔案')
@Controller('files')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class FilesController {
  constructor(private filesService: FilesService) {}

  @Post('upload')
  @ApiOperation({
    summary: '上傳檔案（欄位名稱 file；workspaceId 必填，須為成員）',
    description:
      '帶 channelId 就只有看得到那個頻道的人能看，上傳者要能在那個頻道發言。大小上限 FILE_MAX_SIZE_MB，超過回 413 file_too_large。',
  })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileUploadInterceptor)
  async upload(
    @Req() req: any,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query('workspaceId') workspaceId: string,
    @Query('channelId') channelId?: string,
    @Query('taskId') taskId?: string,
    @Query('folderPath') folderPath?: string,
    @Query('messageId') messageId?: string,
  ) {
    // 附到訊息改成「帶 channelId 上傳，再用 POST /messages 的 fileIds 附上」。
    // 舊參數不能默默忽略：呼叫的人以為附在私訊上，檔案卻會變成整個工作空間看得到。
    if (messageId) throw new BadRequestException('messageId 已不支援，請帶 channelId 上傳後用 fileIds 附到訊息');
    return this.filesService.saveUpload(req.user.userId, workspaceId, file, { channelId, taskId, folderPath });
  }

  @Get('workspace/:workspaceId/folders')
  @ApiOperation({ summary: '列出工作空間所有資料夾路徑（含前綴）' })
  async listFolders(@Req() req: any, @Param('workspaceId') workspaceId: string) {
    return this.filesService.listFolders(req.user.userId, workspaceId);
  }

  @Patch(':id/folder')
  @ApiOperation({
    summary: '移動檔案到指定資料夾',
    description: 'folderPath 傳 null 或空字串即移到根。路徑中的 / 會被正規化。',
  })
  async moveToFolder(
    @Req() req: any,
    @Param('id') id: string,
    @Body() body: { folderPath?: string | null },
  ) {
    return this.filesService.moveToFolder(req.user.userId, id, body?.folderPath ?? null);
  }

  @Get(':id')
  @ApiOperation({ summary: '取得檔案資訊' })
  async findById(@Req() req: any, @Param('id') id: string) {
    return this.filesService.findById(req.user.userId, id);
  }

  @Get('workspace/:workspaceId')
  @ApiOperation({ summary: '取得工作空間檔案列表' })
  async findByWorkspace(@Req() req: any, @Param('workspaceId') workspaceId: string) {
    return this.filesService.findByWorkspace(req.user.userId, workspaceId);
  }

  @Get('workspace/:workspaceId/browse')
  @ApiOperation({
    summary: '檔案庫：依類別 / 關鍵字 / 分頁',
    description:
      '類別（type）可用 all/image/pdf/doc/video/audio/other；search 對 fileName 做不分大小寫子字串比對；limit 上限 200。每筆是 FileDto 加上 uploader 與 channel（沒有指定頻道時 null）。',
  })
  async browse(
    @Req() req: any,
    @Param('workspaceId') workspaceId: string,
    @Query('type') type?: FileCategory,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('folderPath') folderPath?: string,
  ) {
    return this.filesService.browse(req.user.userId, workspaceId, {
      type,
      search,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
      folderPath,
    });
  }

  @Delete(':id')
  @ApiOperation({ summary: '刪除檔案（上傳者，或工作空間 owner／admin）' })
  async delete(@Req() req: any, @Param('id') id: string) {
    return this.filesService.delete(req.user.userId, id);
  }
}
