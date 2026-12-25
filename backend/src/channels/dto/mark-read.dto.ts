import { IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class MarkReadDto {
  @ApiProperty({ required: false, description: '看到哪一則為止；沒帶就是到現在為止' })
  @IsOptional()
  @IsString()
  lastMessageId?: string;

  @ApiProperty({ required: false, description: '只把這個討論串的提及與通知標成已讀，不動頻道的已讀位置' })
  @IsOptional()
  @IsString()
  threadId?: string;
}
