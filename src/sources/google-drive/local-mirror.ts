/* eslint-disable @typescript-eslint/no-explicit-any */

const HANDLE_DB_NAME = "web-dosbox-local-handles";
const HANDLE_STORE_NAME = "handles";
const MIRROR_HANDLE_KEY = "gdrive-local-mirror-dir";

let activeMirrorRootHandle: any | null = null;

function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        req.result.createObjectStore(HANDLE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function getActiveDriveMirrorHandle(): any | null {
  return activeMirrorRootHandle;
}

export function setActiveDriveMirrorHandle(handle: any | null): void {
  activeMirrorRootHandle = handle;
}

export async function savePersistedDriveMirrorHandle(
  handle: any,
): Promise<void> {
  activeMirrorRootHandle = handle;
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).put(handle, MIRROR_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IDB errors
  }
}

export async function loadPersistedDriveMirrorHandle(): Promise<any | null> {
  try {
    const db = await openHandleDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readonly");
      const req = tx.objectStore(HANDLE_STORE_NAME).get(MIRROR_HANDLE_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function clearPersistedDriveMirrorHandle(): Promise<void> {
  activeMirrorRootHandle = null;
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).delete(MIRROR_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}

/**
 * Ensures readwrite permission on the mirror directory handle.
 * When interactive=true (inside a user click), prompts the browser permission dialog if needed.
 */
export async function ensureMirrorHandleWritable(
  handle: any,
  interactive = false,
): Promise<boolean> {
  if (!handle) return false;
  try {
    const q = await handle.queryPermission?.({ mode: "readwrite" });
    if (q === "granted") return true;
    if (!interactive || q === "denied") return false;
    if (typeof handle.requestPermission === "function") {
      const req = await handle.requestPermission({ mode: "readwrite" });
      return req === "granted";
    }
  } catch {
    return false;
  }
  return false;
}

async function findCaseInsensitiveEntryName(
  dirHandle: any,
  targetName: string,
): Promise<string> {
  const upper = targetName.toUpperCase();
  for await (const [name] of dirHandle.entries()) {
    if (name.toUpperCase() === upper) {
      return name;
    }
  }
  return targetName;
}

async function getSubDirHandleCaseInsensitive(
  rootHandle: any,
  parts: string[],
  create: boolean,
): Promise<any | null> {
  let current = rootHandle;
  for (const part of parts) {
    if (!part) continue;
    const actualName = await findCaseInsensitiveEntryName(current, part);
    try {
      current = await current.getDirectoryHandle(actualName, { create });
    } catch {
      return null;
    }
  }
  return current;
}

export async function getGameMirrorDirHandle(
  rootHandle: any,
  gameRelDirParts: string[],
  create: boolean,
): Promise<any | null> {
  return getSubDirHandleCaseInsensitive(rootHandle, gameRelDirParts, create);
}

export interface MirrorFileReadResult {
  actualRelPath: string;
  bytes: Uint8Array;
  lastModified: number;
}

export async function readMirrorFileCaseInsensitive(
  gameDirHandle: any,
  relPath: string,
): Promise<MirrorFileReadResult | null> {
  const parts = relPath.replace(/^\/+/, "").split("/").filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) return null;

  const parentDir =
    parts.length > 0
      ? await getSubDirHandleCaseInsensitive(gameDirHandle, parts, false)
      : gameDirHandle;
  if (!parentDir) return null;

  const actualName = await findCaseInsensitiveEntryName(parentDir, fileName);
  try {
    const fileHandle = await parentDir.getFileHandle(actualName, {
      create: false,
    });
    const file: File = await fileHandle.getFile();
    const bytes = new Uint8Array(await file.arrayBuffer());
    return {
      actualRelPath: [...parts, actualName].join("/"),
      bytes,
      lastModified: file.lastModified,
    };
  } catch {
    return null;
  }
}

export async function writeMirrorFileCaseInsensitive(
  gameDirHandle: any,
  relPath: string,
  bytes: Uint8Array,
  options?: { backupInitial?: boolean },
): Promise<{ relPath: string }> {
  const parts = relPath.replace(/^\/+/, "").split("/").filter(Boolean);
  const fileName = parts.pop();
  if (!fileName) {
    throw new Error("유효하지 않은 파일 경로입니다.");
  }

  const targetDir = await getSubDirHandleCaseInsensitive(
    gameDirHandle,
    parts,
    true,
  );
  const actualName = await findCaseInsensitiveEntryName(targetDir, fileName);

  if (options?.backupInitial && actualName.toLowerCase() !== "cover.png") {
    try {
      const existingHandle = await targetDir.getFileHandle(actualName, {
        create: false,
      });
      const existingFile: File = await existingHandle.getFile();
      const backupRoot = await gameDirHandle.getDirectoryHandle(
        ".initial-backup",
        { create: true },
      );
      const backupDir = await getSubDirHandleCaseInsensitive(
        backupRoot,
        parts,
        true,
      );
      try {
        await backupDir.getFileHandle(actualName, { create: false });
      } catch {
        const backupFileHandle = await backupDir.getFileHandle(actualName, {
          create: true,
        });
        const writable = await backupFileHandle.createWritable();
        await writable.write(await existingFile.arrayBuffer());
        await writable.close();
      }
    } catch {
      // No pre-existing file to back up
    }
  }

  const fileHandle = await targetDir.getFileHandle(actualName, {
    create: true,
  });
  const writable = await fileHandle.createWritable();
  await writable.write(bytes);
  await writable.close();

  return { relPath: [...parts, actualName].join("/") };
}
