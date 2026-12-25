import { BadRequestException, HttpStatus } from '@nestjs/common';
import { storableText } from '../channels/chat-text';
import { apiError } from '../common/api-error';

/** 使用者能送的類型；`system` 只有後端自己能發。 */
export const SENDABLE_TYPES = ['text', 'image', 'file', 'whiteboard'] as const;
export type SendableType = (typeof SENDABLE_TYPES)[number];

export const MAX_CONTENT_LENGTH = 10_000;
const MAX_FILES = 10;
const MAX_CLIENT_ID_LENGTH = 64;
/** metadata 只放少量附加資料，不是另一個放內容的地方。 */
const MAX_METADATA_LENGTH = 16_384;

/** 各個入口（REST、socket、bot、排程、自動化）給的訊息內容，還沒檢查過。 */
export interface MessageInput {
  content?: string | null;
  type?: string;
  metadata?: unknown;
  parentId?: string | null;
  clientId?: string | null;
  fileIds?: string[];
}

/** 檢查過、可以寫進資料庫的內容。 */
export interface MessageDraft {
  content: string | null;
  type: SendableType;
  metadata: Record<string, unknown> | null;
  parentId: string | null;
  clientId: string | null;
  fileIds: string[];
}

export const emptyMessage = () => apiError(HttpStatus.BAD_REQUEST, 'empty_message', '訊息沒有內容');

/** 只有空白等於沒有內容，回 null。 */
export function toContent(text: string | null | undefined): string | null {
  const content = storableText(text ?? '');
  if (!content.trim()) return null;
  if (Array.from(content).length > MAX_CONTENT_LENGTH) {
    throw new BadRequestException(`訊息最長 ${MAX_CONTENT_LENGTH} 字`);
  }
  return content;
}

/** 送出規則（規格 §5.2）裡不必查資料庫的部分。 */
export function toDraft(input: MessageInput): MessageDraft {
  const type = SENDABLE_TYPES.find((t) => t === (input.type ?? 'text'));
  if (!type) throw new BadRequestException(`type 只能是 ${SENDABLE_TYPES.join('、')}`);
  const fileIds = [...new Set(input.fileIds ?? [])];
  if (fileIds.length > MAX_FILES) throw new BadRequestException(`一則訊息最多 ${MAX_FILES} 個附件`);
  if ((input.clientId ?? '').length > MAX_CLIENT_ID_LENGTH) {
    throw new BadRequestException(`clientId 最長 ${MAX_CLIENT_ID_LENGTH} 字`);
  }
  const content = toContent(input.content);
  // 白板訊息的內容就是白板本身
  if (!content && fileIds.length === 0 && type !== 'whiteboard') throw emptyMessage();
  return {
    content,
    type,
    metadata: toMetadata(input.metadata),
    parentId: input.parentId || null,
    clientId: input.clientId || null,
    fileIds,
  };
}

function toMetadata(value: unknown): Record<string, unknown> | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException('metadata 必須是物件');
  const json = JSON.stringify(value);
  if (json.length > MAX_METADATA_LENGTH) throw new BadRequestException('metadata 太大');
  return JSON.parse(json, (_key, field) => (typeof field === 'string' ? storableText(field) : field));
}
