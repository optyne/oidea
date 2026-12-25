import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsChannelName, IsChannelText } from './channel-fields';

export class CreateChannelDto {
  @ApiProperty({ example: 'general' })
  @IsChannelName()
  name: string;

  /** 私訊走 `POST /channels/dm`。 */
  @ApiProperty({ example: 'public', enum: ['public', 'private'] })
  @IsOptional()
  @IsIn(['public', 'private'])
  type?: 'public' | 'private';

  @ApiProperty({ required: false, nullable: true, type: String })
  @IsChannelText()
  description?: string | null;

  @ApiProperty()
  @IsString()
  workspaceId: string;

  @ApiProperty({ required: false, type: [String], description: '建立時一起拉進來的人' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  memberIds?: string[];
}
