import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { UrlSigner } from '../storage/url-signer';
import { CreateWhiteboardDto } from './dto/create-whiteboard.dto';
import { UpdateWhiteboardDto } from './dto/update-whiteboard.dto';
import { thumbnailUrlOf } from './thumbnail-url';

/** 回給前端的欄位；`data`（舊畫布的內容）是內部資料，不外流。 */
const BOARD_FIELDS = {
  id: true,
  workspaceId: true,
  projectId: true,
  title: true,
  description: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** 白板全公司共用：同工作空間的人都看得到、改得到、刪得掉。每個方法都先檢查工作空間成員身分。 */
@Injectable()
export class WhiteboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signer: UrlSigner,
  ) {}

  /** 白板存在、沒被刪、而且這個人是工作空間成員。HTTP 與 socket 都用這一個檢查。 */
  async assertAccess(userId: string, boardId: string): Promise<{ id: string; workspaceId: string }> {
    const board = await this.prisma.whiteboard.findUnique({
      where: { id: boardId, deletedAt: null },
      select: { id: true, workspaceId: true },
    });
    if (!board) throw new NotFoundException('白板不存在');
    await this.assertMember(userId, board.workspaceId);
    return board;
  }

  async assertMember(userId: string, workspaceId: string): Promise<void> {
    const member = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { userId: true },
    });
    if (!member) throw new ForbiddenException('非此工作空間成員');
  }

  /** 建立白板，連同第一頁，打開就能畫。 */
  async create(userId: string, dto: CreateWhiteboardDto) {
    await this.assertMember(userId, dto.workspaceId);
    const board = await this.prisma.whiteboard.create({
      data: {
        workspaceId: dto.workspaceId,
        projectId: dto.projectId,
        title: dto.title,
        description: dto.description,
        pages: { create: { position: 0, format: 'excalidraw' } },
      },
      select: BOARD_FIELDS,
    });
    return { ...board, pageCount: 1, thumbnailUrl: null };
  }

  async findByWorkspace(userId: string, workspaceId: string) {
    await this.assertMember(userId, workspaceId);
    const boards = await this.prisma.whiteboard.findMany({
      where: { workspaceId, deletedAt: null, isTemplate: false },
      select: {
        ...BOARD_FIELDS,
        pages: {
          where: { deletedAt: null },
          orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
          select: { id: true, thumbnailAt: true, thumbnailId: true },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
    return boards.map(({ pages, ...board }) => ({
      ...board,
      pageCount: pages.length,
      thumbnailUrl: pages.length > 0 ? thumbnailUrlOf(this.signer, board.id, pages[0]) : null,
    }));
  }

  async findById(userId: string, id: string) {
    await this.assertAccess(userId, id);
    return this.prisma.whiteboard.findUniqueOrThrow({ where: { id }, select: BOARD_FIELDS });
  }

  async update(userId: string, id: string, dto: UpdateWhiteboardDto) {
    await this.assertAccess(userId, id);
    return this.prisma.whiteboard.update({
      where: { id },
      data: { title: dto.title, description: dto.description },
      select: BOARD_FIELDS,
    });
  }

  async delete(userId: string, id: string) {
    await this.assertAccess(userId, id);
    await this.prisma.whiteboard.update({ where: { id }, data: { deletedAt: new Date() } });
    return { id };
  }
}
