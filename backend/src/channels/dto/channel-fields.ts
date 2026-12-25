import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { storableText } from '../chat-text';

const cleaned = (clean: (text: string) => unknown) =>
  Transform(({ value }) => (typeof value === 'string' ? clean(storableText(value)) : value));

/** 頻道名稱：去掉頭尾空白與開頭的 `#`，1～50 字。`dm:` 開頭保留給私訊內部使用。 */
export const IsChannelName = () =>
  applyDecorators(
    cleaned((text) => text.replace(/^[\s#]+/, '').trim()),
    IsString(),
    Length(1, 50, { message: '頻道名稱要 1～50 個字' }),
    Matches(/^(?!dm:)/i, { message: '頻道名稱不可以用 dm: 開頭' }),
  );

/** 說明、主題：清空就是 null。 */
export const IsChannelText = () =>
  applyDecorators(
    cleaned((text) => text.trim() || null),
    IsOptional(),
    IsString(),
    MaxLength(500),
  );
