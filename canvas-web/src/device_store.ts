/**
 * 這台裝置上的資料庫（IndexedDB）：還沒送到伺服器的改動與圖片、個人的素材庫。
 * 不能用的時候（無痕模式、空間滿了）會 reject，呼叫端當成沒有存就好，不影響畫畫。
 */
const NAME = 'oidea-canvas';
const STORES = ['elements', 'images', 'library'] as const;
export type StoreName = (typeof STORES)[number];

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => STORES.forEach((store) => request.result.createObjectStore(store));
    request.onsuccess = () => {
      // 以後的版本要升級資料庫時，不要被這個分頁擋住
      request.result.onversionchange = () => {
        request.result.close();
        opening = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  opening.catch(() => (opening = undefined));
  return opening;
}

/** 在同一個交易裡做完 `work`；真的寫進去才 resolve，回傳 `work` 給的查詢結果。 */
export async function transact<T = undefined>(
  store: StoreName,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = work(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** 鍵的前幾段是 `prefix` 的全部紀錄。 */
export const startingWith = (...prefix: string[]): IDBKeyRange => IDBKeyRange.bound(prefix, [...prefix, []]);
