import { Module } from '@nestjs/common';
import { FilePresenter } from './file-presenter';
import { StorageService } from './storage.service';
import { UrlSigner } from './url-signer';

/** 物件儲存與簽章網址。不依賴任何業務模組，檔案、訊息、白板都能匯入。 */
@Module({
  providers: [StorageService, UrlSigner, FilePresenter],
  exports: [StorageService, UrlSigner, FilePresenter],
})
export class StorageModule {}
