import { IsArray, IsIn, IsObject, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { SENDABLE_TYPES } from '../message-draft';

/** 這裡只檢查型別；長度、數量與內容的規則在 `toDraft`，所有發訊息的入口共用。 */
export class CreateMessageDto {
  @ApiProperty()
  @IsString()
  channelId: string;

  @ApiProperty({ required: false, description: '最長 10,000 字' })
  @IsOptional()
  @IsString()
  content?: string | null;

  @ApiProperty({ required: false, enum: SENDABLE_TYPES })
  @IsOptional()
  @IsIn(SENDABLE_TYPES)
  type?: string;

  @ApiProperty({ required: false, type: Object })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown> | null;

  @ApiProperty({ required: false, description: '回覆哪一則主訊息' })
  @IsOptional()
  @IsString()
  parentId?: string | null;

  @ApiProperty({ required: false, description: '重送用：同一個值只會有一則訊息，最長 64 字' })
  @IsOptional()
  @IsString()
  clientId?: string | null;

  @ApiProperty({ required: false, type: [String], description: '先上傳好的檔案，最多 10 個' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  fileIds?: string[];
}

export class UpdateMessageDto {
  @ApiProperty()
  @IsString()
  content: string;
}

export class AddReactionDto {
  @ApiProperty({ example: '👍' })
  @IsString()
  emoji: string;
}
