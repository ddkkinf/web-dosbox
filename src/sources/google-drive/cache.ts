export interface DriveCachedFile {
  key: string; // `${gameId}::${relPath}`
  gameId: string;
  relPath: string;
  fileId: string;
  md5Checksum?: string;
  modifiedTime?: string;
  size: number;
  bytes: Uint8Array;
  cachedAt: number;
}

const CACHE_DB_NAME = "web-dosbox-gdrive-cache";
const CACHE_STORE_NAME = "files";
const GAME_ID_INDEX = "by_gameId";

let dbPromise: Promise<IDBDatabase> | null = null;

function openCacheDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = window.indexedDB.open(CACHE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
        const store = db.createObjectStore(CACHE_STORE_NAME, {
          keyPath: "key",
        });
        store.createIndex(GAME_ID_INDEX, "gameId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

export function makeDriveCacheKey(gameId: string, relPath: string): string {
  return `${gameId}::${relPath}`;
}

export async function getCachedDriveGameFiles(
  gameId: string,
): Promise<Map<string, DriveCachedFile>> {
  const result = new Map<string, DriveCachedFile>();
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readonly");
      const index = tx.objectStore(CACHE_STORE_NAME).index(GAME_ID_INDEX);
      const req = index.getAll(IDBKeyRange.only(gameId));
      req.onsuccess = () => {
        const items = (req.result || []) as DriveCachedFile[];
        for (const item of items) {
          result.set(item.relPath, item);
        }
        resolve();
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Cache read failure should never block Drive playback
  }
  return result;
}

export async function getCachedDriveFile(
  gameId: string,
  relPath: string,
): Promise<DriveCachedFile | null> {
  try {
    const db = await openCacheDb();
    return await new Promise<DriveCachedFile | null>((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readonly");
      const req = tx
        .objectStore(CACHE_STORE_NAME)
        .get(makeDriveCacheKey(gameId, relPath));
      req.onsuccess = () => resolve((req.result as DriveCachedFile) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function putCachedDriveFile(
  entry: Omit<DriveCachedFile, "key" | "cachedAt">,
): Promise<void> {
  try {
    const db = await openCacheDb();
    const record: DriveCachedFile = {
      ...entry,
      key: makeDriveCacheKey(entry.gameId, entry.relPath),
      cachedAt: Date.now(),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      tx.objectStore(CACHE_STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IDB quota/write errors; runtime still functions with remote Drive
  }
}

export async function deleteCachedDriveGame(gameId: string): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      const store = tx.objectStore(CACHE_STORE_NAME);
      const index = store.index(GAME_ID_INDEX);
      const req = index.openKeyCursor(IDBKeyRange.only(gameId));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}

export async function clearAllDriveCache(): Promise<void> {
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      tx.objectStore(CACHE_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}
