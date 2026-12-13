export const MAX_DRIVE_SAVE_HISTORY = 50;

export type DriveSaveHistoryAction =
  | "auto-save"
  | "mirror-sync"
  | "rollback";

export interface DriveSaveHistoryEntry {
  id: number;
  createdAt: number;
  gameId: string;
  gameTitle: string;
  folderId: string;
  relPath: string;
  fileId: string;
  action: DriveSaveHistoryAction;
  size: number;
  md5: string;
  bytes: Uint8Array;
  previousSize?: number;
  previousMd5?: string;
  previousBytes?: Uint8Array;
  userEmail?: string;
  note?: string;
}

export interface DriveSaveHistorySummary {
  id: number;
  createdAt: number;
  gameId: string;
  gameTitle: string;
  folderId: string;
  relPath: string;
  fileId: string;
  action: DriveSaveHistoryAction;
  size: number;
  md5: string;
  previousSize?: number;
  previousMd5?: string;
  hasPrevious: boolean;
  userEmail?: string;
  note?: string;
}

export type NewDriveSaveHistoryInput = Omit<
  DriveSaveHistoryEntry,
  "id" | "createdAt"
> & {
  createdAt?: number;
};

const HISTORY_DB_NAME = "web-dosbox-gdrive-save-history";
const HISTORY_STORE_NAME = "entries";
const GAME_ID_INDEX = "by_gameId";
const CREATED_AT_INDEX = "by_createdAt";
export const DRIVE_SAVE_HISTORY_CHANGED_EVENT =
  "web-dosbox-drive-save-history-changed";

let historyDbPromise: Promise<IDBDatabase> | null = null;

function notifyHistoryChanged(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(DRIVE_SAVE_HISTORY_CHANGED_EVENT));
  } catch {
    // Ignore event dispatch errors
  }
}

function openHistoryDb(): Promise<IDBDatabase> {
  if (historyDbPromise) return historyDbPromise;
  historyDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = window.indexedDB.open(HISTORY_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(HISTORY_STORE_NAME)) {
        const store = db.createObjectStore(HISTORY_STORE_NAME, {
          keyPath: "id",
          autoIncrement: true,
        });
        store.createIndex(GAME_ID_INDEX, "gameId", { unique: false });
        store.createIndex(CREATED_AT_INDEX, "createdAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      historyDbPromise = null;
      reject(req.error);
    };
  });
  return historyDbPromise;
}

function toSummary(entry: DriveSaveHistoryEntry): DriveSaveHistorySummary {
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    gameId: entry.gameId,
    gameTitle: entry.gameTitle,
    folderId: entry.folderId,
    relPath: entry.relPath,
    fileId: entry.fileId,
    action: entry.action,
    size: entry.size,
    md5: entry.md5,
    previousSize: entry.previousSize,
    previousMd5: entry.previousMd5,
    hasPrevious: Boolean(entry.previousBytes && entry.previousBytes.byteLength > 0),
    userEmail: entry.userEmail,
    note: entry.note,
  };
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/**
 * Records a Google Drive save upload snapshot locally in IndexedDB and prunes
 * older entries beyond MAX_DRIVE_SAVE_HISTORY (50).
 */
export async function recordDriveSaveHistory(
  input: NewDriveSaveHistoryInput,
): Promise<DriveSaveHistorySummary | null> {
  if (typeof window === "undefined" || !window.indexedDB) return null;
  try {
    const db = await openHistoryDb();
    const record: Omit<DriveSaveHistoryEntry, "id"> = {
      createdAt: input.createdAt ?? Date.now(),
      gameId: input.gameId,
      gameTitle: input.gameTitle,
      folderId: input.folderId,
      relPath: input.relPath,
      fileId: input.fileId,
      action: input.action,
      size: input.size,
      md5: input.md5,
      bytes: copyBytes(input.bytes),
      previousSize: input.previousSize,
      previousMd5: input.previousMd5,
      previousBytes: input.previousBytes
        ? copyBytes(input.previousBytes)
        : undefined,
      userEmail: input.userEmail,
      note: input.note,
    };

    const insertedId = await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE_NAME, "readwrite");
      const store = tx.objectStore(HISTORY_STORE_NAME);
      const addReq = store.add(record);
      let newId = -1;

      addReq.onsuccess = () => {
        newId = Number(addReq.result);
        // Prune oldest entries if total exceeds MAX_DRIVE_SAVE_HISTORY
        const keysReq = store.getAllKeys();
        keysReq.onsuccess = () => {
          const keys = (keysReq.result as number[]).sort((a, b) => a - b);
          const excess = keys.length - MAX_DRIVE_SAVE_HISTORY;
          if (excess > 0) {
            for (let i = 0; i < excess; i++) {
              store.delete(keys[i]);
            }
          }
        };
      };

      tx.oncomplete = () => resolve(newId);
      tx.onerror = () => reject(tx.error);
    });

    notifyHistoryChanged();
    return toSummary({ ...record, id: insertedId });
  } catch (err) {
    console.warn("Failed to record Google Drive save history:", err);
    return null;
  }
}

export async function listDriveSaveHistory(options?: {
  gameId?: string;
  limit?: number;
}): Promise<DriveSaveHistorySummary[]> {
  if (typeof window === "undefined" || !window.indexedDB) return [];
  try {
    const db = await openHistoryDb();
    const entries = await new Promise<DriveSaveHistoryEntry[]>((resolve, reject) => {
      const tx = db.transaction(HISTORY_STORE_NAME, "readonly");
      const store = tx.objectStore(HISTORY_STORE_NAME);
      const req = options?.gameId
        ? store.index(GAME_ID_INDEX).getAll(IDBKeyRange.only(options.gameId))
        : store.getAll();
      req.onsuccess = () =>
        resolve((req.result || []) as DriveSaveHistoryEntry[]);
      req.onerror = () => reject(req.error);
    });

    entries.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
    const sliced = options?.limit ? entries.slice(0, options.limit) : entries;
    return sliced.map(toSummary);
  } catch {
    return [];
  }
}

export async function getDriveSaveHistoryEntry(
  id: number,
): Promise<DriveSaveHistoryEntry | null> {
  if (typeof window === "undefined" || !window.indexedDB) return null;
  try {
    const db = await openHistoryDb();
    return await new Promise<DriveSaveHistoryEntry | null>((resolve) => {
      const tx = db.transaction(HISTORY_STORE_NAME, "readonly");
      const req = tx.objectStore(HISTORY_STORE_NAME).get(id);
      req.onsuccess = () =>
        resolve((req.result as DriveSaveHistoryEntry) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function getDriveSaveHistoryCount(
  gameId?: string,
): Promise<number> {
  if (typeof window === "undefined" || !window.indexedDB) return 0;
  try {
    const db = await openHistoryDb();
    return await new Promise<number>((resolve) => {
      const tx = db.transaction(HISTORY_STORE_NAME, "readonly");
      const store = tx.objectStore(HISTORY_STORE_NAME);
      const req = gameId
        ? store.index(GAME_ID_INDEX).count(IDBKeyRange.only(gameId))
        : store.count();
      req.onsuccess = () => resolve(Number(req.result) || 0);
      req.onerror = () => resolve(0);
    });
  } catch {
    return 0;
  }
}

export async function deleteDriveSaveHistoryEntry(id: number): Promise<void> {
  if (typeof window === "undefined" || !window.indexedDB) return;
  try {
    const db = await openHistoryDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(HISTORY_STORE_NAME, "readwrite");
      tx.objectStore(HISTORY_STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    notifyHistoryChanged();
  } catch {
    // Ignore
  }
}

export async function clearDriveSaveHistory(gameId?: string): Promise<void> {
  if (typeof window === "undefined" || !window.indexedDB) return;
  try {
    const db = await openHistoryDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(HISTORY_STORE_NAME, "readwrite");
      const store = tx.objectStore(HISTORY_STORE_NAME);
      if (!gameId) {
        store.clear();
      } else {
        const index = store.index(GAME_ID_INDEX);
        const req = index.openKeyCursor(IDBKeyRange.only(gameId));
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            store.delete(cursor.primaryKey);
            cursor.continue();
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    notifyHistoryChanged();
  } catch {
    // Ignore
  }
}
