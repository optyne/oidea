import { ValidateIf } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { IsChannelName, IsChannelText } from './channel-fields';

/** 沒帶的欄位不動。 */
export class UpdateChannelDto {
  @ApiProperty({ required: false })
  @ValidateIf((dto) => dto.name !== undefined)
  @IsChannelName()
  name?: string;

  @ApiProperty({ required: false, nullable: true, type: String })
  @IsChannelText()
  description?: string | null;

  @ApiProperty({ required: false, nullable: true, type: String })
  @IsChannelText()
  topic?: string | null;
}
