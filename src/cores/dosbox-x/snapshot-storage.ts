const DB_NAME = "web-dosbox-x-snapshots";
const DB_VERSION = 1;
const STORE_NAME = "snapshots";

export interface StoredSnapshotRecord {
  key: string;
  gameId: string;
  slot: number;
  bytes: ArrayBuffer;
  savedAt: number;
}

function makeKey(gameId: string, slot: number): string {
  return `${gameId.normalize("NFC")}::slot${slot}`;
}

function openSnapshotDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveSnapshotToIdb(
  gameId: string,
  slot: number,
  bytes: Uint8Array,
): Promise<number> {
  const db = await openSnapshotDb();
  const savedAt = Date.now();
  const copy = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;

  const record: StoredSnapshotRecord = {
    key: makeKey(gameId, slot),
    gameId: gameId.normalize("NFC"),
    slot,
    bytes: copy,
    savedAt,
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return savedAt;
}

export async function loadSnapshotFromIdb(
  gameId: string,
  slot: number,
): Promise<{ bytes: Uint8Array; savedAt: number } | null> {
  const db = await openSnapshotDb();
  const record = await new Promise<StoredSnapshotRecord | undefined>(
    (resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(makeKey(gameId, slot));
      req.onsuccess = () => resolve(req.result as StoredSnapshotRecord | undefined);
      req.onerror = () => reject(req.error);
    },
  );
  db.close();
  if (!record || !record.bytes) return null;
  return {
    bytes: new Uint8Array(record.bytes),
    savedAt: record.savedAt,
  };
}
