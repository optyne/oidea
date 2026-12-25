import { Injectable } from '@nestjs/common';
import { UrlSigner } from './url-signer';

/** 回給客戶端的檔案資料。`url` 是相對於 `/api` 的簽章網址，前端用 `resolveApiUrl()` 補上主機。 */
export interface FileDto {
  id: string;
  workspaceId: string;
  uploaderId: string;
  messageId: string | null;
  taskId: string | null;
  channelId: string | null;
  fileName: string;
  fileType: string;
  fileSize: number;
  folderPath: string | null;
  createdAt: Date;
  url: string;
}

export const filePathOf = (fileId: string) => `/files/${fileId}/content`;

/**
 * 檔案列 → FileDto。所有會把檔案回給客戶端的地方都要經過這裡：
 * 資料庫裡的 `url`、`objectKey`、`internal` 是內部資料，不外流。
 * 呼叫前必須先確認對方看得到這個檔案，因為簽章網址不再檢查身分。
 */
@Injectable()
export class FilePresenter {
  constructor(private readonly signer: UrlSigner) {}

  toDto(file: Omit<FileDto, 'url'>): FileDto {
    return {
      id: file.id,
      workspaceId: file.workspaceId,
      uploaderId: file.uploaderId,
      messageId: file.messageId,
      taskId: file.taskId,
      channelId: file.channelId,
      fileName: file.fileName,
      fileType: file.fileType,
      fileSize: file.fileSize,
      folderPath: file.folderPath,
      createdAt: file.createdAt,
      url: this.signer.sign(filePathOf(file.id)),
    };
  }
}
