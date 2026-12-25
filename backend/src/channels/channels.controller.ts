import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ChannelsService } from './channels.service';
import { AddMembersDto, OpenDmDto } from './dto/channel-members.dto';
import { CreateChannelDto } from './dto/create-channel.dto';
import { MarkReadDto } from './dto/mark-read.dto';
import { UpdateChannelDto } from './dto/update-channel.dto';
import { ReadStateService } from './read-state.service';

@ApiTags('頻道')
@Controller('channels')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class ChannelsController {
  constructor(
    private readonly channels: ChannelsService,
    private readonly readState: ReadStateService,
  ) {}

  @Get()
  @ApiOperation({ summary: '看得到的頻道與私訊，含未讀數' })
  list(@Req() req: any, @Query('workspaceId') workspaceId: string) {
    return this.channels.list(req.user.userId, workspaceId);
  }

  @Post()
  @ApiOperation({ summary: '建立頻道' })
  create(@Req() req: any, @Body() dto: CreateChannelDto) {
    return this.channels.create(req.user.userId, dto);
  }

  @Post('dm')
  @ApiOperation({ summary: '開私訊（同一群人永遠是同一個）' })
  openDm(@Req() req: any, @Body() dto: OpenDmDto) {
    return this.channels.openDm(req.user.userId, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: '頻道與成員' })
  findOne(@Req() req: any, @Param('id') id: string) {
    return this.channels.findOne(req.user.userId, id);
  }

  @Patch(':id')
  @ApiOperation({ summary: '改名稱、說明、主題' })
  update(@Req() req: any, @Param('id') id: string, @Body() dto: UpdateChannelDto) {
    return this.channels.update(req.user.userId, id, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: '刪除頻道' })
  delete(@Req() req: any, @Param('id') id: string) {
    return this.channels.delete(req.user.userId, id);
  }

  @Post(':id/join')
  @ApiOperation({ summary: '加入公開頻道' })
  join(@Req() req: any, @Param('id') id: string) {
    return this.channels.join(req.user.userId, id);
  }

  @Post(':id/leave')
  @ApiOperation({ summary: '離開頻道' })
  leave(@Req() req: any, @Param('id') id: string) {
    return this.channels.leave(req.user.userId, id);
  }

  @Post(':id/members')
  @ApiOperation({ summary: '拉人進頻道' })
  addMembers(@Req() req: any, @Param('id') id: string, @Body() dto: AddMembersDto) {
    return this.channels.addMembers(req.user.userId, id, dto.userIds);
  }

  @Delete(':id/members/:userId')
  @ApiOperation({ summary: '移出成員（移除自己等於離開）' })
  removeMember(@Req() req: any, @Param('id') id: string, @Param('userId') userId: string) {
    return this.channels.removeMember(req.user.userId, id, userId);
  }

  @Post(':id/read')
  @ApiOperation({ summary: '標記已讀' })
  markRead(@Req() req: any, @Param('id') id: string, @Body() dto: MarkReadDto) {
    return this.readState.markRead(req.user.userId, id, dto);
  }
}
