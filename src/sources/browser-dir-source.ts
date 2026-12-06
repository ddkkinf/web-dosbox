/* eslint-disable @typescript-eslint/no-explicit-any */
import { writeFileToDosFs } from "../dos/dos-fs";
import {
  COVER_CANDIDATES,
  OrderedGameConfig,
  buildGameConfigFromRelPaths,
  isExecutable,
  isMetadataOrCoverFile,
  sortAndCleanOrderedGames,
} from "./game-metadata";
import { IdbSaveStorage } from "./idb-save-storage";
import {
  GameCatalogResult,
  GameConfig,
  GameRuntimeSource,
  GameSourceProvider,
  MountProgress,
} from "./types";

const HANDLE_DB_NAME = "web-dosbox-local-handles";
const HANDLE_STORE_NAME = "handles";
const ROOT_HANDLE_KEY = "root-games-dir";

// Keep active directory handles in memory keyed by game.id
const gameDirHandles = new Map<string, any>();
// Fallback in-memory file map for browsers using <input webkitdirectory>
const fallbackGameFiles = new Map<string, Map<string, File>>();

export interface CachedBrowserSession {
  rootHandle: any | null;
  displayDir: string;
  games: GameConfig[];
}

// In-memory session cache so returning from a game to Launcher never drops or re-scans the folder
let cachedBrowserSession: CachedBrowserSession | null = null;

export function getCachedBrowserSession(): CachedBrowserSession | null {
  return cachedBrowserSession;
}

export function clearCachedBrowserSession(): void {
  cachedBrowserSession = null;
}

export function hasFileSystemAccessApi(): boolean {
  return typeof window !== "undefined" && "showDirectoryPicker" in window;
}

export function getBrowserGameDirHandle(gameId: string): any | undefined {
  return gameDirHandles.get(gameId);
}

async function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(HANDLE_STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function savePersistedRootDirHandle(handle: any): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).put(handle, ROOT_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IDB handle persistence errors
  }
}

export async function loadPersistedRootDirHandle(): Promise<any | null> {
  try {
    const db = await openHandleDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readonly");
      const req = tx.objectStore(HANDLE_STORE_NAME).get(ROOT_HANDLE_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function clearPersistedRootDirHandle(): Promise<void> {
  try {
    const db = await openHandleDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(HANDLE_STORE_NAME, "readwrite");
      tx.objectStore(HANDLE_STORE_NAME).delete(ROOT_HANDLE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

async function collectDirHandleFiles(
  dirHandle: any,
  prefix = "",
): Promise<Array<{ relPath: string; fileHandle: any }>> {
  const results: Array<{ relPath: string; fileHandle: any }> = [];
  for await (const [name, entry] of dirHandle.entries()) {
    if (name.startsWith(".")) continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    if (entry.kind === "directory") {
      const nested = await collectDirHandleFiles(entry, relPath);
      results.push(...nested);
    } else if (entry.kind === "file") {
      results.push({ relPath, fileHandle: entry });
    }
  }
  return results;
}

async function dirHandleHasDirectGameFiles(dirHandle: any): Promise<boolean> {
  for await (const [name, entry] of dirHandle.entries()) {
    if (name.startsWith(".")) continue;
    if (entry.kind !== "file") continue;
    if (name.toLowerCase() === "game.json") return true;
    if (isExecutable(name)) return true;
  }
  return false;
}

async function buildGameConfigFromDirHandle(
  id: string,
  dirHandle: any,
  parentName: string,
  folderGroup?: string,
  folderName?: string,
): Promise<OrderedGameConfig | null> {
  const allEntries = await collectDirHandleFiles(dirHandle);
  if (allEntries.length === 0) return null;

  let customMeta: Record<string, any> = {};
  const metaEntry = allEntries.find(
    (e) => e.relPath.toLowerCase() === "game.json",
  );
  if (metaEntry) {
    try {
      const file: File = await metaEntry.fileHandle.getFile();
      customMeta = JSON.parse(await file.text());
    } catch {
      // Ignore malformed game.json
    }
  }

  let coverImage: string | undefined;
  for (const candidate of COVER_CANDIDATES) {
    const found = allEntries.find(
      (e) => e.relPath.toLowerCase() === candidate,
    );
    if (found) {
      try {
        const file: File = await found.fileHandle.getFile();
        coverImage = URL.createObjectURL(file);
        break;
      } catch {
        // Ignore unreadable cover
      }
    }
  }

  const leafName = folderName || id;
  const config = buildGameConfigFromRelPaths({
    id,
    leafName,
    allRelPaths: allEntries.map((e) => e.relPath),
    customMeta,
    coverImage,
    gameFile: `browser-dir://${id}`,
    sourceType: "browser-dir",
    defaultBadge: "로컬 폴더",
    defaultDescription: `${parentName}/${leafName} 로컬 폴더에서 불러온 DOS 게임`,
    localPath: `${parentName}/${leafName}`,
    folderGroup,
  });

  if (config) {
    gameDirHandles.set(id, dirHandle);
  }
  return config;
}

export async function scanDirectoryHandleForGames(rootHandle: any): Promise<{
  displayDir: string;
  games: GameConfig[];
}> {
  gameDirHandles.clear();
  const games: OrderedGameConfig[] = [];

  // Check subdirectories first (e.g. picking ~/games/dos-box)
  for await (const [name, entry] of rootHandle.entries()) {
    if (name.startsWith(".")) continue;
    if (entry.kind !== "directory") continue;

    if (await dirHandleHasDirectGameFiles(entry)) {
      const config = await buildGameConfigFromDirHandle(
        name,
        entry,
        rootHandle.name,
      );
      if (config) games.push(config);
    } else {
      // Parent group folder containing multiple game subfolders (e.g. ~/games/dos-box/대항해시대2/water2)
      const groupItems: OrderedGameConfig[] = [];
      for await (const [subName, subEntry] of entry.entries()) {
        if (subName.startsWith(".") || subEntry.kind !== "directory") continue;
        const subConfig = await buildGameConfigFromDirHandle(
          `${name}/${subName}`,
          subEntry,
          `${rootHandle.name}/${name}`,
          name,
          subName,
        );
        if (subConfig) groupItems.push(subConfig);
      }
      if (groupItems.length > 0) {
        games.push(...groupItems);
      } else {
        const fallbackConfig = await buildGameConfigFromDirHandle(
          name,
          entry,
          rootHandle.name,
        );
        if (fallbackConfig) games.push(fallbackConfig);
      }
    }
  }

  // If no game subdirectories were found, check if the selected folder itself is a single DOS game folder
  if (games.length === 0) {
    const singleConfig = await buildGameConfigFromDirHandle(
      rootHandle.name,
      rootHandle,
      "로컬 폴더",
    );
    if (singleConfig) {
      games.push(singleConfig);
    }
  }

  await savePersistedRootDirHandle(rootHandle);

  const cleanGames = sortAndCleanOrderedGames(games);
  cachedBrowserSession = {
    rootHandle,
    displayDir: rootHandle.name,
    games: cleanGames,
  };

  return {
    displayDir: rootHandle.name,
    games: cleanGames,
  };
}

/**
 * Fallback scanner for <input type="file" webkitdirectory multiple>
 */
export async function scanFileListForGames(fileList: FileList): Promise<{
  displayDir: string;
  games: GameConfig[];
}> {
  fallbackGameFiles.clear();
  const files = Array.from(fileList);
  if (files.length === 0) {
    return { displayDir: "선택된 폴더", games: [] };
  }

  const firstRel = (files[0] as any).webkitRelativePath || files[0].name;
  const rootName = firstRel.split("/")[0] || "선택된 폴더";

  // Group files by top-level subfolder (or single folder if executables are at root)
  const hasRootExec = files.some((f) => {
    const rel = ((f as any).webkitRelativePath || f.name)
      .split("/")
      .slice(1)
      .join("/");
    return !rel.includes("/") && isExecutable(rel);
  });

  const grouped = new Map<
    string,
    { files: Map<string, File>; folderGroup?: string; leafName: string }
  >();

  // First pass: check which top-level subfolders directly contain executables or game.json
  const topLevelHasDirectGame = new Set<string>();
  if (!hasRootExec) {
    for (const file of files) {
      const fullRel: string = (file as any).webkitRelativePath || file.name;
      const parts = fullRel.split("/").filter(Boolean);
      if (parts.some((p) => p.startsWith("."))) continue;
      if (parts.length === 3) {
        const fileName = parts[2];
        if (fileName.toLowerCase() === "game.json" || isExecutable(fileName)) {
          topLevelHasDirectGame.add(parts[1]);
        }
      }
    }
  }

  for (const file of files) {
    const fullRel: string = (file as any).webkitRelativePath || file.name;
    const parts = fullRel.split("/").filter(Boolean);
    if (parts.some((p) => p.startsWith("."))) continue;

    if (hasRootExec) {
      const relPath = parts.slice(1).join("/");
      if (!relPath) continue;
      let entry = grouped.get(rootName);
      if (!entry) {
        entry = { files: new Map(), leafName: rootName };
        grouped.set(rootName, entry);
      }
      entry.files.set(relPath, file);
    } else if (parts.length >= 3) {
      const topDir = parts[1];
      if (topLevelHasDirectGame.has(topDir)) {
        const relPath = parts.slice(2).join("/");
        let entry = grouped.get(topDir);
        if (!entry) {
          entry = { files: new Map(), leafName: topDir };
          grouped.set(topDir, entry);
        }
        entry.files.set(relPath, file);
      } else if (parts.length >= 4) {
        // Parent group folder: root/<group>/<game>/<files...>
        const subDir = parts[2];
        const gameId = `${topDir}/${subDir}`;
        const relPath = parts.slice(3).join("/");
        let entry = grouped.get(gameId);
        if (!entry) {
          entry = { files: new Map(), folderGroup: topDir, leafName: subDir };
          grouped.set(gameId, entry);
        }
        entry.files.set(relPath, file);
      }
    }
  }

  const games: OrderedGameConfig[] = [];
  for (const [id, { files: fileMap, folderGroup, leafName }] of grouped.entries()) {
    const allPaths = Array.from(fileMap.keys());
    let customMeta: Record<string, any> = {};
    const metaKey = allPaths.find((p) => p.toLowerCase() === "game.json");
    if (metaKey) {
      try {
        customMeta = JSON.parse(await fileMap.get(metaKey)!.text());
      } catch {
        // ignore
      }
    }

    let coverImage: string | undefined;
    for (const candidate of COVER_CANDIDATES) {
      const foundKey = allPaths.find((p) => p.toLowerCase() === candidate);
      if (foundKey) {
        coverImage = URL.createObjectURL(fileMap.get(foundKey)!);
        break;
      }
    }

    const config = buildGameConfigFromRelPaths({
      id,
      leafName,
      allRelPaths: allPaths,
      customMeta,
      coverImage,
      gameFile: `browser-dir://${id}`,
      sourceType: "browser-dir",
      defaultBadge: "로컬 폴더",
      defaultDescription: `${rootName}/${id} 로컬 폴더 게임`,
      localPath: `${rootName}/${id}`,
      folderGroup,
    });

    if (config) {
      fallbackGameFiles.set(id, fileMap);
      games.push(config);
    }
  }

  const cleanGames = sortAndCleanOrderedGames(games);
  cachedBrowserSession = {
    rootHandle: null,
    displayDir: rootName,
    games: cleanGames,
  };

  return {
    displayDir: rootName,
    games: cleanGames,
  };
}

/**
 * Extracts all files of a browser-picked directory into DOSBox virtual FS.
 */
async function extractBrowserDirToDosFs(
  dosFs: any,
  gameId: string,
  onProgress?: (progress: MountProgress) => void,
): Promise<void> {
  const dirHandle = gameDirHandles.get(gameId);
  if (dirHandle) {
    const entries = await collectDirHandleFiles(dirHandle);
    const gameEntries = entries.filter((e) => !isMetadataOrCoverFile(e.relPath));
    let loaded = 0;
    for (const item of gameEntries) {
      const file: File = await item.fileHandle.getFile();
      const bytes = new Uint8Array(await file.arrayBuffer());
      writeFileToDosFs(dosFs, item.relPath, bytes);
      loaded += 1;
      onProgress?.({
        phase: "extracting",
        loaded,
        total: gameEntries.length,
      });
    }
    dosFs.chdir?.("/");
    return;
  }

  const fileMap = fallbackGameFiles.get(gameId);
  if (fileMap) {
    const gameEntries = Array.from(fileMap.entries()).filter(
      ([relPath]) => !isMetadataOrCoverFile(relPath),
    );
    let loaded = 0;
    for (const [relPath, file] of gameEntries) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      writeFileToDosFs(dosFs, relPath, bytes);
      loaded += 1;
      onProgress?.({
        phase: "extracting",
        loaded,
        total: gameEntries.length,
      });
    }
    dosFs.chdir?.("/");
    return;
  }

  throw new Error(
    "선택된 로컬 게임 폴더 핸들을 찾을 수 없습니다. 폴더를 다시 선택해 주세요.",
  );
}

async function getSubDirHandle(
  rootHandle: any,
  dirParts: string[],
  create: boolean,
): Promise<any> {
  let current = rootHandle;
  for (const part of dirParts) {
    current = await current.getDirectoryHandle(part, { create });
  }
  return current;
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

/**
 * Writes a changed file directly back to the user's local folder via FileSystemDirectoryHandle.
 */
async function writeBrowserDirFile(
  gameId: string,
  relPath: string,
  bytes: Uint8Array,
): Promise<{ ok: boolean; relPath: string }> {
  const dirHandle = gameDirHandles.get(gameId);
  if (!dirHandle) {
    throw new Error("로컬 폴더 쓰기 권한이 없습니다.");
  }

  const parts = relPath.replace(/^\/+/, "").split("/").filter(Boolean);
  const fileName = parts.pop()!;
  const targetDir = await getSubDirHandle(dirHandle, parts, true);
  const actualName = await findCaseInsensitiveEntryName(targetDir, fileName);

  // Back up initial original file into .initial-backup/ before first overwrite
  if (actualName.toLowerCase() !== "cover.png") {
    try {
      const existingHandle = await targetDir.getFileHandle(actualName, {
        create: false,
      });
      const existingFile: File = await existingHandle.getFile();
      const backupRoot = await dirHandle.getDirectoryHandle(".initial-backup", {
        create: true,
      });
      const backupDir = await getSubDirHandle(backupRoot, parts, true);
      try {
        await backupDir.getFileHandle(actualName, { create: false });
      } catch {
        // Backup doesn't exist yet -> create it
        const backupFileHandle = await backupDir.getFileHandle(actualName, {
          create: true,
        });
        const writable = await backupFileHandle.createWritable();
        await writable.write(await existingFile.arrayBuffer());
        await writable.close();
      }
    } catch {
      // File did not exist previously, no initial backup needed
    }
  }

  const fileHandle = await targetDir.getFileHandle(actualName, {
    create: true,
  });
  const writable = await fileHandle.createWritable();
  await writable.write(bytes);
  await writable.close();

  return { ok: true, relPath: [...parts, actualName].join("/") };
}

/**
 * Restores initial backup files in the user's local folder via FileSystemDirectoryHandle.
 */
async function resetBrowserDirFiles(gameId: string): Promise<void> {
  const dirHandle = gameDirHandles.get(gameId);
  if (!dirHandle) {
    throw new Error("로컬 폴더 핸들을 찾을 수 없습니다.");
  }

  try {
    const backupRoot = await dirHandle.getDirectoryHandle(".initial-backup", {
      create: false,
    });
    const backups = await collectDirHandleFiles(backupRoot);
    for (const item of backups) {
      const file: File = await item.fileHandle.getFile();
      const parts = item.relPath.split("/").filter(Boolean);
      const fileName = parts.pop()!;
      const targetDir = await getSubDirHandle(dirHandle, parts, true);
      const destHandle = await targetDir.getFileHandle(fileName, {
        create: true,
      });
      const writable = await destHandle.createWritable();
      await writable.write(await file.arrayBuffer());
      await writable.close();
    }
  } catch {
    throw new Error("초기 세이브 백업(.initial-backup)이 아직 없습니다.");
  }
}

/**
 * Creates a GameRuntimeSource for a game loaded from a browser-picked directory.
 * Transparently handles both read-write File System Access API handles and read-only webkitdirectory + IDB fallback.
 */
export function createBrowserDirRuntimeSource(
  game: GameConfig,
): GameRuntimeSource {
  const hasWritableHandle = Boolean(getBrowserGameDirHandle(game.id));

  if (hasWritableHandle) {
    return {
      storageLabel: "로컬 폴더",
      syncDebounceMs: 450,
      canSaveCoverDirectly: true,

      async mountToDosFs(dosFs: any, onProgress?: (p: MountProgress) => void) {
        await extractBrowserDirToDosFs(dosFs, game.id, onProgress);
      },

      async saveFile(relPath: string, bytes: Uint8Array) {
        const res = await writeBrowserDirFile(game.id, relPath, bytes);
        return { relPath: res.relPath };
      },

      async resetSaves() {
        await resetBrowserDirFiles(game.id);
        return {
          message:
            "로컬 폴더 세이브가 초기 상태로 복원되었습니다. 런처에서 다시 실행하세요.",
        };
      },
    };
  }

  const idbStorage = new IdbSaveStorage(game.id, game.saveFile || "SAVE.DAT");
  return {
    storageLabel: "브라우저 저장소",
    syncDebounceMs: 450,
    canSaveCoverDirectly: false,

    async mountToDosFs(dosFs: any, onProgress?: (p: MountProgress) => void) {
      await extractBrowserDirToDosFs(dosFs, game.id, onProgress);
      onProgress?.({
        phase: "restoring-saves",
        message: "브라우저 세이브를 복원하는 중...",
      });
      await idbStorage.restoreToDosFs(dosFs);
    },

    saveFile(relPath: string, bytes: Uint8Array) {
      return idbStorage.saveFile(relPath, bytes);
    },

    readSavedFile(relPath: string) {
      return idbStorage.readFile(relPath);
    },

    resetSaves() {
      return idbStorage.reset();
    },
  };
}

export function createBrowserDirSourceProvider(
  rootHandle: any,
): GameSourceProvider {
  return {
    id: `browser-dir:${rootHandle?.name || "selected"}`,
    label: "브라우저 로컬 폴더",
    sourceType: "browser-dir",

    async listGames(): Promise<GameCatalogResult> {
      const scanned = await scanDirectoryHandleForGames(rootHandle);
      return {
        sourceType: "browser-dir",
        displayDir: scanned.displayDir,
        games: scanned.games,
      };
    },

    createRuntimeSource(game: GameConfig): GameRuntimeSource {
      return createBrowserDirRuntimeSource(game);
    },
  };
}
