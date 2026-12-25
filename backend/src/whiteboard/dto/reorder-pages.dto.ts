import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsString } from 'class-validator';

export class ReorderPagesDto {
  @ApiProperty({ type: [String], description: '所有現存頁面的 id，依新的順序' })
  @IsArray()
  @IsString({ each: true })
  orderedIds: string[];
}
