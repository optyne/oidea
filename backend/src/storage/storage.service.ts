import { Readable } from 'stream';
import { Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as Minio from 'minio';

export interface StoredObject {
  stream: Readable;
  size: number;
  contentType: string;
}

/** 連不上時，最多每隔這麼久再試一次。 */
const RETRY_INTERVAL_MS = 5000;

/**
 * 物件儲存（MinIO）的唯一入口。檔案上傳、白板圖片與縮圖都走這裡。
 *
 * 啟動時連不上不會讓後端起不來；之後每次要用時會再試一次（最多每 5 秒一次），
 * 所以 MinIO 比後端晚啟動也會自己恢復，不必重啟後端。
 */
@Injectable()
export class StorageService implements OnModuleInit {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: Minio.Client;
  readonly bucket: string;
  private ready = false;
  private connecting: Promise<void> | null = null;
  private lastAttemptAt = 0;

  constructor(config: ConfigService) {
    this.bucket = config.get('MINIO_BUCKET', 'oidea-uploads');
    this.client = new Minio.Client({
      endPoint: config.get('MINIO_ENDPOINT', 'localhost'),
      port: Number(config.get('MINIO_PORT', 9000)),
      useSSL: false,
      accessKey: config.get('MINIO_ACCESS_KEY', 'oidea_minio'),
      secretKey: config.get('MINIO_SECRET_KEY', 'oidea_minio_secret_dev'),
    });
  }

  onModuleInit(): void {
    void this.connect();
  }

  /** 沒連上就再試一次；還是不行回 503。 */
  async assertReady(): Promise<void> {
    if (!this.ready && (this.connecting || Date.now() - this.lastAttemptAt >= RETRY_INTERVAL_MS)) {
      await this.connect();
    }
    if (!this.ready) {
      throw new ServiceUnavailableException('檔案儲存服務暫時不可用（MinIO 未連線）');
    }
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.assertReady();
    await this.client.putObject(this.bucket, key, body, body.length, { 'Content-Type': contentType });
  }

  /** 物件不存在回 null；其他錯誤往上拋。`range` 是位元組位置（start 起算 0）。 */
  async get(key: string, range?: { start: number; length: number }): Promise<StoredObject | null> {
    await this.assertReady();
    try {
      const stat = await this.client.statObject(this.bucket, key);
      const stream = range
        ? await this.client.getPartialObject(this.bucket, key, range.start, range.length)
        : await this.client.getObject(this.bucket, key);
      const contentType = (stat.metaData?.['content-type'] as string | undefined) ?? 'application/octet-stream';
      return { stream, size: stat.size, contentType };
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'NotFound' || code === 'NoSuchKey') return null;
      throw err;
    }
  }

  async remove(key: string): Promise<void> {
    await this.assertReady();
    await this.client.removeObject(this.bucket, key);
  }

  private connect(): Promise<void> {
    this.connecting ??= this.ensureBucket().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async ensureBucket(): Promise<void> {
    this.lastAttemptAt = Date.now();
    try {
      if (!(await this.client.bucketExists(this.bucket))) {
        await this.client.makeBucket(this.bucket);
      }
      this.ready = true;
      this.logger.log(`MinIO 連線成功，bucket=${this.bucket}`);
    } catch (err) {
      this.logger.warn(`MinIO 連線失敗（檔案功能暫時不可用）：${(err as Error).message}`);
    }
  }
}
