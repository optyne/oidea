import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import { apiError } from '../common/api-error';

const DEFAULT_MAX_MB = 50;

/** 單檔大小上限（MB）。`FILE_MAX_SIZE_MB` 沒設或不是正數時用 50。 */
export function maxFileSizeMb(config: ConfigService): number {
  const mb = Number(config.get('FILE_MAX_SIZE_MB'));
  return Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_MB;
}

/**
 * 接收 multipart 裡的 `file` 欄位，放在記憶體。
 *
 * - 大小邊收邊算，超過就停止保留內容，不會整個讀進記憶體才拒絕；回 413 `file_too_large`。
 * - 檔名用 UTF-8 解讀（multer 預設 latin1，中文會變亂碼）。本來就標明編碼的 `filename*=` 不受影響。
 */
@Injectable()
export class FileUploadInterceptor implements NestInterceptor {
  private readonly maxMb: number;
  private readonly receiver: NestInterceptor;

  constructor(config: ConfigService) {
    this.maxMb = maxFileSizeMb(config);
    const options = {
      // 收到的量「等於」這個數字時就算超過，所以要 +1，剛好等於上限的檔案才過得去
      limits: { fileSize: Math.floor(this.maxMb * 1024 * 1024) + 1 },
      // Nest 的型別還沒有這個欄位（multer 2.1 起支援）
      defParamCharset: 'utf8',
    };
    this.receiver = new (FileInterceptor('file', options))();
  }

  async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      return await this.receiver.intercept(context, next);
    } catch (err) {
      if (!(err instanceof PayloadTooLargeException)) throw err;
      throw apiError(HttpStatus.PAYLOAD_TOO_LARGE, 'file_too_large', `檔案太大，上限是 ${this.maxMb} MB`);
    }
  }
}
