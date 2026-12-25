import { filePathOf } from '../storage/file-presenter';
import { UrlSigner } from '../storage/url-signer';

/** 縮圖接口的路徑（相對於 `/api`），也是簽章簽的內容。 */
export const thumbnailPathOf = (boardId: string, pageId: string) =>
  `/whiteboard/${boardId}/pages/${pageId}/thumbnail`;

/**
 * 頁面縮圖的簽章網址；還沒有縮圖回 null。
 * 帶 `v=<更新時間>`：縮圖換了網址就變，瀏覽器才不會一直顯示舊的。
 * 以前的縮圖是一般檔案（`thumbnailId`），還沒重新產生之前照樣看得到。
 */
export function thumbnailUrlOf(
  signer: UrlSigner,
  boardId: string,
  page: { id: string; thumbnailAt: Date | null; thumbnailId: string | null },
): string | null {
  if (page.thumbnailAt) {
    return signer.sign(thumbnailPathOf(boardId, page.id), { v: String(page.thumbnailAt.getTime()) });
  }
  return page.thumbnailId ? signer.sign(filePathOf(page.thumbnailId)) : null;
}
