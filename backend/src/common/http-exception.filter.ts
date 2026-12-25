import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

/**
 * express 的 body parser 在進到 Nest 之前丟的錯（內容太大、JSON 壞掉）：不是 HttpException，
 * 是帶著 4xx status 的一般錯誤。這是送出的人的問題，不是伺服器錯誤。
 */
function bodyParserError(exception: unknown): { status: number; message: string } | null {
  const e = exception as { status?: unknown; type?: unknown } | null;
  if (typeof e?.type !== 'string' || typeof e.status !== 'number' || e.status < 400 || e.status > 499) return null;
  return { status: e.status, message: e.status === 413 ? '內容太大' : '請求格式錯誤' };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const isHttp = exception instanceof HttpException;
    const parserError = isHttp ? null : bodyParserError(exception);
    const status = isHttp
      ? (exception as HttpException).getStatus()
      : (parserError?.status ?? HttpStatus.INTERNAL_SERVER_ERROR);

    let message: string | string[] = '伺服器內部錯誤';
    let errorCode: string | undefined;
    // 機器可讀的錯誤碼（例如 SSO exchange 的 `invalid_ticket`），有給才放進 body
    let code: string | undefined;
    // 附帶的明細（例如 owner_transfer_required 要移交的工作空間清單）；只放白名單內的欄位
    let workspaces: unknown[] | undefined;
    // H3 leave_insufficient_balance：目前期間還剩幾天
    let remaining: number | undefined;
    if (isHttp) {
      const res = (exception as HttpException).getResponse();
      if (typeof res === 'string') {
        message = res;
      } else if (res && typeof res === 'object') {
        const obj = res as Record<string, any>;
        message = obj.message ?? message;
        errorCode = obj.error;
        if (typeof obj.code === 'string') code = obj.code;
        if (Array.isArray(obj.workspaces)) workspaces = obj.workspaces;
        if (typeof obj.remaining === 'number') remaining = obj.remaining;
      }
    } else if (parserError) {
      message = parserError.message;
    }
    // 其他錯誤的原文含檔案路徑、SQL、連線位址，只寫 log，不回給客戶端。

    if (status >= 500) {
      // log 不含 query string（例如 OIDC callback 的 code、state）
      const pathOnly = (request.originalUrl ?? request.url ?? '').split('?')[0];
      this.logger.error(
        `${request.method} ${pathOnly} - ${JSON.stringify(exception instanceof Error ? exception.message : isHttp ? message : String(exception))}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    response.status(status).json({
      statusCode: status,
      error: errorCode,
      ...(code ? { code } : {}),
      ...(workspaces ? { workspaces } : {}),
      ...(remaining !== undefined ? { remaining } : {}),
      message,
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }
}
