/* eslint-disable @typescript-eslint/no-explicit-any */
import { writeFileToDosFs } from "../dos/dos-fs";
import { md5Hex } from "../utils/md5";
import {
  COVER_CANDIDATES,
  OrderedGameConfig,
  buildGameConfigFromRelPaths,
  isExecutable,
  isMetadataOrCoverFile,
  sortAndCleanOrderedGames,
} from "./game-metadata";
import {
  DRIVE_FOLDER_MIME,
  DriveFileMeta,
  DriveTreeEntry,
  copyDriveFile,
  createDriveFolder,
  downloadDriveFileBytes,
  ensureDriveFolderPath,
  findDriveFolderByName,
  findOrCreateDriveFolder,
  listAllAccessibleDriveFiles,
  listDriveChildren,
  listDriveFolderTreeRecursive,
  updateDriveFileBytes,
  uploadNewDriveFile,
} from "./google-drive/api";
import {
  GoogleAuthSession,
  GoogleUserProfile,
  ensureValidAccessToken,
  getGoogleAuthSession,
  getGoogleUserProfile,
  signInWithGoogle,
  signOutGoogle,
} from "./google-drive/auth";
import {
  clearAllDriveCache,
  deleteCachedDriveGame,
  getCachedDriveFile,
  getCachedDriveGameFiles,
  putCachedDriveFile,
} from "./google-drive/cache";
import {
  ensureMirrorHandleWritable,
  getActiveDriveMirrorHandle,
  getGameMirrorDirHandle,
  readMirrorFileCaseInsensitive,
  writeMirrorFileCaseInsensitive,
} from "./google-drive/local-mirror";
import {
  getDriveSaveHistoryEntry,
  recordDriveSaveHistory,
} from "./google-drive/save-history";
import {
  GameCatalogResult,
  GameConfig,
  GameRuntimeSource,
  GameSourceProvider,
  MountProgress,
} from "./types";

export const GOOGLE_DRIVE_ROOT_FOLDER_NAME = "Web-DOSBox";

export interface CachedGoogleDriveSession {
  rootFolderId: string;
  rootFolderName: string;
  displayDir: string;
  user: GoogleUserProfile | null;
  games: GameConfig[];
  scannedAt?: number;
}

export interface DriveUploadProgress {
  uploaded: number;
  skipped: number;
  total: number;
  currentFile: string;
}

const DRIVE_CATALOG_STORAGE_KEY = "web-dosbox-gdrive-catalog";

let cachedDriveSession: CachedGoogleDriveSession | null = null;
const gameFolderIdMap = new Map<string, string>();

interface PersistedDriveCatalog {
  rootFolderId: string;
  rootFolderName: string;
  displayDir: string;
  userEmail?: string;
  scannedAt?: number;
  games: Array<Omit<GameConfig, "coverImage">>;
}

function persistDriveCatalog(session: CachedGoogleDriveSession | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!session) {
      window.localStorage.removeItem(DRIVE_CATALOG_STORAGE_KEY);
      return;
    }
    const payload: PersistedDriveCatalog = {
      rootFolderId: session.rootFolderId,
      rootFolderName: session.rootFolderName,
      displayDir: session.displayDir,
      userEmail: session.user?.email,
      scannedAt: session.scannedAt ?? Date.now(),
      games: session.games.map(({ coverImage: _cover, ...rest }) => rest),
    };
    window.localStorage.setItem(
      DRIVE_CATALOG_STORAGE_KEY,
      JSON.stringify(payload),
    );
  } catch {
    // Ignore storage errors
  }
}

/**
 * Rehydrates the last scanned Google Drive catalog from localStorage and restores
 * cover thumbnails from IndexedDB cache so reloading the page shows games instantly.
 */
export async function loadPersistedGoogleDriveCatalog(): Promise<CachedGoogleDriveSession | null> {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DRIVE_CATALOG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedDriveCatalog;
    if (!parsed?.games || !Array.isArray(parsed.games)) return null;

    const currentUser = getGoogleUserProfile();
    if (
      parsed.userEmail &&
      currentUser?.email &&
      parsed.userEmail !== currentUser.email
    ) {
      return null;
    }

    const hydratedGames: GameConfig[] = [];
    for (const item of parsed.games) {
      let coverImage: string | undefined;
      for (const candidate of COVER_CANDIDATES) {
        const cachedCover = await getCachedDriveFile(item.id, candidate);
        if (cachedCover) {
          const blob = new Blob([cachedCover.bytes as unknown as BlobPart], {
            type: guessMimeType(candidate),
          });
          coverImage = URL.createObjectURL(blob);
          break;
        }
      }
      if (item.gameFile.startsWith("gdrive://")) {
        gameFolderIdMap.set(item.id, item.gameFile.slice("gdrive://".length));
      }
      hydratedGames.push({ ...item, coverImage });
    }

    const session: CachedGoogleDriveSession = {
      rootFolderId: parsed.rootFolderId,
      rootFolderName: parsed.rootFolderName,
      displayDir: parsed.displayDir,
      user: currentUser,
      games: hydratedGames,
      scannedAt: parsed.scannedAt,
    };
    cachedDriveSession = session;
    return session;
  } catch {
    return null;
  }
}

export function getCachedGoogleDriveSession(): CachedGoogleDriveSession | null {
  return cachedDriveSession;
}

export function clearCachedGoogleDriveSession(): void {
  cachedDriveSession = null;
  gameFolderIdMap.clear();
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const workerCount = Math.min(limit, items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIdx < items.length) {
        const current = nextIdx;
        nextIdx += 1;
        await worker(items[current], current);
      }
    }),
  );
}

function guessMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".txt") || lower.endsWith(".bat")) return "text/plain";
  return "application/octet-stream";
}

function isCacheFresh(
  cached: { fileId: string; md5Checksum?: string; modifiedTime?: string } | undefined,
  remote: DriveFileMeta,
): boolean {
  if (!cached) return false;
  if (cached.fileId !== remote.id) return false;
  if (remote.md5Checksum && cached.md5Checksum) {
    return cached.md5Checksum === remote.md5Checksum;
  }
  if (remote.modifiedTime && cached.modifiedTime) {
    return cached.modifiedTime === remote.modifiedTime;
  }
  return false;
}

async function fetchMetaOrCoverBytesCached(
  gameId: string,
  relPath: string,
  file: DriveFileMeta,
): Promise<Uint8Array> {
  const cached = await getCachedDriveFile(gameId, relPath);
  if (isCacheFresh(cached ?? undefined, file) && cached) {
    return cached.bytes;
  }
  const bytes = await downloadDriveFileBytes(file.id);
  await putCachedDriveFile({
    gameId,
    relPath,
    fileId: file.id,
    md5Checksum: file.md5Checksum,
    modifiedTime: file.modifiedTime,
    size: bytes.byteLength,
    bytes,
  });
  return bytes;
}

async function driveFolderHasDirectGameFiles(
  children: DriveFileMeta[],
): Promise<boolean> {
  return children.some((child) => {
    if (child.mimeType === DRIVE_FOLDER_MIME) return false;
    if (child.name.startsWith(".")) return false;
    return (
      child.name.toLowerCase() === "game.json" || isExecutable(child.name)
    );
  });
}

function collectTreeFromIndex(
  folderId: string,
  childrenByParentId: Map<string, DriveFileMeta[]>,
  prefix = "",
): DriveTreeEntry[] {
  const children = childrenByParentId.get(folderId) || [];
  const results: DriveTreeEntry[] = [];
  for (const child of children) {
    if (child.name.startsWith(".")) continue;
    const relPath = prefix ? `${prefix}/${child.name}` : child.name;
    if (child.mimeType === DRIVE_FOLDER_MIME) {
      results.push(
        ...collectTreeFromIndex(child.id, childrenByParentId, relPath),
      );
    } else {
      results.push({ relPath, file: child });
    }
  }
  return results;
}

async function buildGameConfigFromDriveEntries(
  id: string,
  folder: DriveFileMeta,
  allEntries: DriveTreeEntry[],
  parentPath: string,
  folderGroup?: string,
  leafFolderName?: string,
): Promise<OrderedGameConfig | null> {
  if (allEntries.length === 0) return null;

  let customMeta: Record<string, any> = {};
  const metaEntry = allEntries.find(
    (e) => e.relPath.toLowerCase() === "game.json",
  );
  if (metaEntry) {
    try {
      const bytes = await fetchMetaOrCoverBytesCached(
        id,
        metaEntry.relPath,
        metaEntry.file,
      );
      customMeta = JSON.parse(new TextDecoder("utf-8").decode(bytes));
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
        const bytes = await fetchMetaOrCoverBytesCached(
          id,
          found.relPath,
          found.file,
        );
        const blob = new Blob([bytes as unknown as BlobPart], {
          type: guessMimeType(found.relPath),
        });
        coverImage = URL.createObjectURL(blob);
        break;
      } catch {
        // Ignore unreadable cover
      }
    }
  }

  const totalSize = allEntries.reduce(
    (acc, item) => acc + (Number(item.file.size) || 0),
    0,
  );
  const leafName = leafFolderName || folder.name;

  const config = buildGameConfigFromRelPaths({
    id,
    leafName,
    allRelPaths: allEntries.map((e) => e.relPath),
    customMeta,
    coverImage,
    gameFile: `gdrive://${folder.id}`,
    sourceType: "google-drive",
    defaultBadge: "Google Drive",
    defaultDescription: `Google Drive (${parentPath}/${leafName})에서 동기화되는 DOS 게임`,
    localPath: `Google Drive/${parentPath}/${leafName}`,
    folderGroup,
    totalSize,
  });

  if (config) {
    gameFolderIdMap.set(id, folder.id);
  }
  return config;
}

export async function connectGoogleDriveAccount(options?: {
  prompt?: "" | "consent" | "select_account";
}): Promise<GoogleAuthSession> {
  return signInWithGoogle(options);
}

export async function disconnectGoogleDriveAccount(): Promise<void> {
  clearCachedGoogleDriveSession();
  persistDriveCatalog(null);
  await signOutGoogle();
}

export async function scanGoogleDriveGames(): Promise<CachedGoogleDriveSession> {
  // Fetch all app-accessible files in 1~2 bulk requests instead of dozens of per-folder calls
  const allFiles = await listAllAccessibleDriveFiles();

  let rootFolder =
    allFiles.find(
      (f) =>
        f.mimeType === DRIVE_FOLDER_MIME &&
        f.name === GOOGLE_DRIVE_ROOT_FOLDER_NAME,
    ) ?? null;

  if (!rootFolder) {
    rootFolder = await createDriveFolder(GOOGLE_DRIVE_ROOT_FOLDER_NAME, "root");
  }

  const childrenByParentId = new Map<string, DriveFileMeta[]>();
  for (const file of allFiles) {
    for (const parentId of file.parents || []) {
      let list = childrenByParentId.get(parentId);
      if (!list) {
        list = [];
        childrenByParentId.set(parentId, list);
      }
      list.push(file);
    }
  }

  gameFolderIdMap.clear();

  const topChildren = childrenByParentId.get(rootFolder.id) || [];
  const topFolders = topChildren.filter(
    (c) => c.mimeType === DRIVE_FOLDER_MIME && !c.name.startsWith("."),
  );

  interface ScanTask {
    id: string;
    folder: DriveFileMeta;
    entries: DriveTreeEntry[];
    parentPath: string;
    folderGroup?: string;
    leafFolderName: string;
  }

  const scanTasks: ScanTask[] = [];

  for (const folder of topFolders) {
    const children = childrenByParentId.get(folder.id) || [];
    if (await driveFolderHasDirectGameFiles(children)) {
      scanTasks.push({
        id: `gdrive:${folder.name}`,
        folder,
        entries: collectTreeFromIndex(folder.id, childrenByParentId),
        parentPath: GOOGLE_DRIVE_ROOT_FOLDER_NAME,
        leafFolderName: folder.name,
      });
    } else {
      const subFolders = children.filter(
        (c) => c.mimeType === DRIVE_FOLDER_MIME && !c.name.startsWith("."),
      );
      if (subFolders.length > 0) {
        for (const sub of subFolders) {
          scanTasks.push({
            id: `gdrive:${folder.name}/${sub.name}`,
            folder: sub,
            entries: collectTreeFromIndex(sub.id, childrenByParentId),
            parentPath: `${GOOGLE_DRIVE_ROOT_FOLDER_NAME}/${folder.name}`,
            folderGroup: folder.name,
            leafFolderName: sub.name,
          });
        }
      } else {
        scanTasks.push({
          id: `gdrive:${folder.name}`,
          folder,
          entries: collectTreeFromIndex(folder.id, childrenByParentId),
          parentPath: GOOGLE_DRIVE_ROOT_FOLDER_NAME,
          leafFolderName: folder.name,
        });
      }
    }
  }

  // Hydrate game.json & cover.* in parallel (mostly IndexedDB cache hits)
  const games: OrderedGameConfig[] = [];
  await runWithConcurrency(scanTasks, 6, async (task) => {
    const config = await buildGameConfigFromDriveEntries(
      task.id,
      task.folder,
      task.entries,
      task.parentPath,
      task.folderGroup,
      task.leafFolderName,
    );
    if (config) {
      games.push(config);
    }
  });

  const cleanGames = sortAndCleanOrderedGames(games);
  const session: CachedGoogleDriveSession = {
    rootFolderId: rootFolder.id,
    rootFolderName: rootFolder.name,
    displayDir: `Google Drive/${rootFolder.name}`,
    user: getGoogleUserProfile(),
    games: cleanGames,
    scannedAt: Date.now(),
  };
  cachedDriveSession = session;
  persistDriveCatalog(session);
  return session;
}

export interface LocalFileToUpload {
  relPath: string;
  readBytes: () => Promise<Uint8Array>;
  size: number;
}

async function collectDirHandleFilesForUpload(
  dirHandle: any,
  prefix = "",
): Promise<LocalFileToUpload[]> {
  const results: LocalFileToUpload[] = [];
  for await (const [name, entry] of dirHandle.entries()) {
    if (name.startsWith(".")) continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    if (entry.kind === "directory") {
      const nested = await collectDirHandleFilesForUpload(entry, relPath);
      results.push(...nested);
    } else if (entry.kind === "file") {
      const file: File = await entry.getFile();
      results.push({
        relPath,
        size: file.size,
        readBytes: async () => new Uint8Array(await file.arrayBuffer()),
      });
    }
  }
  return results;
}

/**
 * Uploads a local game directory (picked via showDirectoryPicker) into the user's
 * Google Drive `Web-DOSBox/<folderName>/` folder.
 * Existing files with matching size in the same path are skipped to allow fast resume.
 */
export async function uploadDirectoryHandleToGoogleDrive(
  dirHandle: any,
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{ uploaded: number; skipped: number; total: number }> {
  const files = await collectDirHandleFilesForUpload(dirHandle);
  return uploadEntriesToGoogleDrive(dirHandle.name, files, onProgress);
}

/**
 * Uploads a local game directory (picked via <input webkitdirectory>) into the user's
 * Google Drive `Web-DOSBox/<folderName>/` folder.
 */
export async function uploadFileListToGoogleDrive(
  fileList: FileList,
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{ uploaded: number; skipped: number; total: number }> {
  const rawFiles = Array.from(fileList);
  if (rawFiles.length === 0) {
    return { uploaded: 0, skipped: 0, total: 0 };
  }
  const firstRel = (rawFiles[0] as any).webkitRelativePath || rawFiles[0].name;
  const rootName = firstRel.split("/")[0] || `game_${Date.now()}`;

  const entries: LocalFileToUpload[] = [];
  for (const file of rawFiles) {
    const fullRel: string = (file as any).webkitRelativePath || file.name;
    const parts = fullRel.split("/").filter(Boolean);
    if (parts.some((p) => p.startsWith("."))) continue;
    const relPath = parts.length > 1 ? parts.slice(1).join("/") : file.name;
    if (!relPath) continue;
    entries.push({
      relPath,
      size: file.size,
      readBytes: async () => new Uint8Array(await file.arrayBuffer()),
    });
  }

  return uploadEntriesToGoogleDrive(rootName, entries, onProgress);
}

async function uploadEntriesToGoogleDrive(
  pickedFolderName: string,
  entries: LocalFileToUpload[],
  onProgress?: (progress: DriveUploadProgress) => void,
): Promise<{ uploaded: number; skipped: number; total: number }> {
  if (entries.length === 0) {
    throw new Error("업로드할 파일이 폴더 안에 없습니다.");
  }

  const rootFolder = await findOrCreateDriveFolder(
    GOOGLE_DRIVE_ROOT_FOLDER_NAME,
    "root",
  );

  // If the picked folder directly contains a game (e.g. sam3/MAIN.EXE), place it at
  // Web-DOSBox/<pickedFolderName>/. Otherwise (e.g. picking ~/games/dos-box with multiple
  // game/group subfolders), mirror its subfolders directly under Web-DOSBox/.
  const isSingleGameFolder = entries.some((entry) => {
    if (entry.relPath.includes("/")) return false;
    const lower = entry.relPath.toLowerCase();
    return lower === "game.json" || isExecutable(entry.relPath);
  });

  let targetFolder: DriveFileMeta;
  if (isSingleGameFolder) {
    const direct = await findDriveFolderByName(pickedFolderName, rootFolder.id);
    if (direct) {
      targetFolder = direct;
    } else {
      // Also check 1 level deeper (e.g. Web-DOSBox/대항해시대2/water2) so uploading
      // a single variant folder updates it in place instead of creating a duplicate
      let groupedMatch: DriveFileMeta | null = null;
      const topChildren = await listDriveChildren(rootFolder.id);
      for (const child of topChildren) {
        if (child.mimeType !== DRIVE_FOLDER_MIME || child.name.startsWith(".")) {
          continue;
        }
        const nested = await findDriveFolderByName(pickedFolderName, child.id);
        if (nested) {
          groupedMatch = nested;
          break;
        }
      }
      targetFolder =
        groupedMatch ??
        (await findOrCreateDriveFolder(pickedFolderName, rootFolder.id));
    }
  } else {
    targetFolder = rootFolder;
  }

  // Check existing files in the destination folder to allow fast resume / avoid duplicates
  const existingTree = await listDriveFolderTreeRecursive(targetFolder.id);
  const existingByUpperPath = new Map<string, DriveTreeEntry>();
  for (const item of existingTree) {
    existingByUpperPath.set(item.relPath.toUpperCase(), item);
  }

  // Pre-create all unique subdirectories sequentially so concurrent uploads don't create duplicate folders
  const folderCache = new Map<string, string>();
  const uniqueDirPaths = new Set<string>();
  for (const entry of entries) {
    const parts = entry.relPath.split("/").filter(Boolean);
    parts.pop();
    if (parts.length > 0) {
      uniqueDirPaths.add(parts.join("/"));
    }
  }
  const sortedDirPaths = Array.from(uniqueDirPaths).sort(
    (a, b) => a.split("/").length - b.split("/").length,
  );
  for (const dirPath of sortedDirPaths) {
    await ensureDriveFolderPath(
      targetFolder.id,
      dirPath.split("/"),
      folderCache,
    );
  }

  let uploaded = 0;
  let skipped = 0;
  const total = entries.length;

  await runWithConcurrency(entries, 4, async (entry) => {
    const existing = existingByUpperPath.get(entry.relPath.toUpperCase());
    const bytes = await entry.readBytes();

    // Compare MD5 checksum (not just file size) so fixed-size DOS save files
    // like KOUKAI2.DAT or GAMEFILE.000 are always uploaded when modified.
    if (
      existing &&
      Number(existing.file.size) === bytes.byteLength &&
      existing.file.md5Checksum &&
      md5Hex(bytes) === existing.file.md5Checksum.toLowerCase()
    ) {
      skipped += 1;
      onProgress?.({
        uploaded,
        skipped,
        total,
        currentFile: `${entry.relPath} (변경 없음)`,
      });
      return;
    }

    const mime = guessMimeType(entry.relPath);

    if (existing) {
      await updateDriveFileBytes(existing.file.id, bytes, mime);
    } else {
      const parts = entry.relPath.split("/").filter(Boolean);
      const fileName = parts.pop()!;
      const parentId =
        parts.length > 0
          ? await ensureDriveFolderPath(targetFolder.id, parts, folderCache)
          : targetFolder.id;
      await uploadNewDriveFile(parentId, fileName, bytes, mime);
    }

    uploaded += 1;
    onProgress?.({
      uploaded,
      skipped,
      total,
      currentFile: existing ? `${entry.relPath} (갱신됨)` : entry.relPath,
    });
  });

  return { uploaded, skipped, total };
}

function resolveDriveFolderId(game: GameConfig): string {
  const mapped = gameFolderIdMap.get(game.id);
  if (mapped) return mapped;
  if (game.gameFile.startsWith("gdrive://")) {
    return game.gameFile.slice("gdrive://".length);
  }
  throw new Error("Google Drive 게임 폴더 ID를 찾을 수 없습니다.");
}

function resolveDriveGameRelDirPartsFromId(gameId: string): string[] {
  const raw = gameId.startsWith("gdrive:")
    ? gameId.slice("gdrive:".length)
    : gameId;
  return raw.split("/").filter(Boolean);
}

function resolveDriveGameRelDirParts(game: GameConfig): string[] {
  return resolveDriveGameRelDirPartsFromId(game.id);
}

export interface RollbackDriveSaveResult {
  gameId: string;
  relPath: string;
  bytes: Uint8Array;
  updatedMeta: DriveFileMeta;
}

function formatShortTimestamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Restores a Google Drive save file to either the uploaded snapshot ("uploaded")
 * or the state right before that upload happened ("previous").
 * Updates Google Drive, local mirror folder (if connected), and IndexedDB cache,
 * and records the rollback itself in local history so even a rollback can be undone.
 */
export async function rollbackDriveSaveHistoryEntry(
  entryId: number,
  target: "uploaded" | "previous" = "uploaded",
): Promise<RollbackDriveSaveResult> {
  const entry = await getDriveSaveHistoryEntry(entryId);
  if (!entry) {
    throw new Error("선택한 세이브 이력을 찾을 수 없습니다.");
  }

  const restoreBytes =
    target === "previous" ? entry.previousBytes : entry.bytes;
  if (!restoreBytes) {
    throw new Error("이 이력에는 업로드 직전 스냅샷 데이터가 없습니다.");
  }

  await ensureValidAccessToken(60_000);

  // Locate current file in the game's Drive folder
  const currentTree = await listDriveFolderTreeRecursive(entry.folderId);
  const existing = currentTree.find(
    (item) => item.relPath.toUpperCase() === entry.relPath.toUpperCase(),
  );
  const finalRelPath = existing?.relPath || entry.relPath;
  const parts = finalRelPath.split("/").filter(Boolean);
  const fileName = parts.pop()!;
  const mime = guessMimeType(fileName);

  // Capture current Drive bytes before overwriting so the rollback itself can be undone
  let beforeRollbackBytes: Uint8Array | undefined;
  if (existing) {
    try {
      beforeRollbackBytes = await downloadDriveFileBytes(existing.file.id);
    } catch {
      // Ignore if current remote file cannot be read
    }
  }

  let updatedMeta: DriveFileMeta;
  if (existing) {
    updatedMeta = await updateDriveFileBytes(
      existing.file.id,
      restoreBytes,
      mime,
    );
  } else {
    const folderCache = new Map<string, string>();
    const parentId =
      parts.length > 0
        ? await ensureDriveFolderPath(entry.folderId, parts, folderCache)
        : entry.folderId;
    updatedMeta = await uploadNewDriveFile(
      parentId,
      fileName,
      restoreBytes,
      mime,
    );
  }

  // Keep local mirror folder in sync if configured and writable
  const mirrorRoot = getActiveDriveMirrorHandle();
  if (mirrorRoot && (await ensureMirrorHandleWritable(mirrorRoot, false))) {
    try {
      const relDirParts = resolveDriveGameRelDirPartsFromId(entry.gameId);
      const gameMirrorDir = await getGameMirrorDirHandle(
        mirrorRoot,
        relDirParts,
        true,
      );
      if (gameMirrorDir) {
        await writeMirrorFileCaseInsensitive(
          gameMirrorDir,
          finalRelPath,
          restoreBytes,
          { backupInitial: false },
        );
      }
    } catch (err) {
      console.warn("Mirror sync during rollback warning:", err);
    }
  }

  // Keep IndexedDB Drive cache in sync
  await putCachedDriveFile({
    gameId: entry.gameId,
    relPath: finalRelPath,
    fileId: updatedMeta.id,
    md5Checksum: updatedMeta.md5Checksum,
    modifiedTime: updatedMeta.modifiedTime,
    size: restoreBytes.byteLength,
    bytes: restoreBytes,
  });

  // Record this rollback itself in local history
  await recordDriveSaveHistory({
    gameId: entry.gameId,
    gameTitle: entry.gameTitle,
    folderId: entry.folderId,
    relPath: finalRelPath,
    fileId: updatedMeta.id,
    action: "rollback",
    size: restoreBytes.byteLength,
    md5: (updatedMeta.md5Checksum || md5Hex(restoreBytes)).toLowerCase(),
    bytes: restoreBytes,
    previousSize: beforeRollbackBytes?.byteLength,
    previousMd5: beforeRollbackBytes
      ? md5Hex(beforeRollbackBytes).toLowerCase()
      : undefined,
    previousBytes: beforeRollbackBytes,
    userEmail: getGoogleUserProfile()?.email || entry.userEmail,
    note:
      target === "previous"
        ? `${formatShortTimestamp(entry.createdAt)} 업로드 직전 상태로 롤백`
        : `${formatShortTimestamp(entry.createdAt)} 버전으로 롤백`,
  });

  return {
    gameId: entry.gameId,
    relPath: finalRelPath,
    bytes: restoreBytes,
    updatedMeta,
  };
}

/**
 * Runtime source for a Google Drive game:
 * - When a local mirror folder (e.g. ~/games/dos-box) is configured via File System Access API,
 *   uses that real local directory as the cache/mirror (2-way MD5 diff sync on mount + writes to
 *   BOTH local disk and Google Drive on save).
 * - Otherwise uses browser IndexedDB as the local cache (works on mobile/Safari too).
 */
export function createGoogleDriveRuntimeSource(
  game: GameConfig,
): GameRuntimeSource {
  const folderId = resolveDriveFolderId(game);
  const gameRelDirParts = resolveDriveGameRelDirParts(game);
  const initialMirrorRoot = getActiveDriveMirrorHandle();

  const remoteFilesByUpperPath = new Map<string, DriveTreeEntry>();
  const lastKnownRemoteBytesByUpperPath = new Map<string, Uint8Array>();
  const subfolderIdCache = new Map<string, string>();
  const backupFolderIdCache = new Map<string, string>();
  let backupRootFolderId: string | null = null;
  let activeGameMirrorDir: any | null = null;

  async function ensureInitialBackup(
    existingEntry: DriveTreeEntry,
    dirParts: string[],
    actualName: string,
  ): Promise<void> {
    if (actualName.toLowerCase() === "cover.png") return;
    try {
      if (!backupRootFolderId) {
        const backupRoot = await findOrCreateDriveFolder(
          ".initial-backup",
          folderId,
        );
        backupRootFolderId = backupRoot.id;
      }
      const backupParentId =
        dirParts.length > 0
          ? await ensureDriveFolderPath(
              backupRootFolderId,
              dirParts,
              backupFolderIdCache,
            )
          : backupRootFolderId;

      const existingBackups = await listDriveChildren(backupParentId);
      const alreadyBackedUp = existingBackups.some(
        (f) => f.name.toUpperCase() === actualName.toUpperCase(),
      );
      if (!alreadyBackedUp) {
        await copyDriveFile(existingEntry.file.id, backupParentId, actualName);
      }
    } catch (err) {
      console.warn("Google Drive initial backup warning:", err);
    }
  }

  return {
    storageLabel: initialMirrorRoot
      ? `로컬(${initialMirrorRoot.name}) + Google Drive`
      : "Google Drive",
    syncDebounceMs: 1000,
    canSaveCoverDirectly: true,

    async mountToDosFs(
      dosFs: any,
      onProgress?: (progress: MountProgress) => void,
    ) {
      onProgress?.({
        phase: "downloading",
        message: "Google Drive 연결을 확인하는 중...",
      });

      // Proactively ensure at least 15 minutes remain on the access token when starting a play session
      await ensureValidAccessToken(15 * 60_000);

      // Check if a local mirror folder is configured and writable
      const mirrorRoot = getActiveDriveMirrorHandle();
      if (mirrorRoot && (await ensureMirrorHandleWritable(mirrorRoot, true))) {
        activeGameMirrorDir = await getGameMirrorDirHandle(
          mirrorRoot,
          gameRelDirParts,
          true,
        );
      } else {
        activeGameMirrorDir = null;
      }

      onProgress?.({
        phase: "downloading",
        message: activeGameMirrorDir
          ? `Google Drive ↔ 로컬 폴더(${mirrorRoot.name}) 비교 중...`
          : "Google Drive 변경 사항을 확인하는 중...",
      });

      const remoteTree = await listDriveFolderTreeRecursive(folderId);

      remoteFilesByUpperPath.clear();
      lastKnownRemoteBytesByUpperPath.clear();
      for (const item of remoteTree) {
        remoteFilesByUpperPath.set(item.relPath.toUpperCase(), item);
      }

      const gameEntries = remoteTree.filter(
        (e) => !isMetadataOrCoverFile(e.relPath),
      );
      const toDownload: DriveTreeEntry[] = [];
      const toPushLocalNewer: Array<{ item: DriveTreeEntry; bytes: Uint8Array }> =
        [];
      const readyFiles = new Map<string, Uint8Array>();

      if (activeGameMirrorDir) {
        // Use the user's real local folder as cache/mirror (MD5 diff)
        for (const item of gameEntries) {
          const localFile = await readMirrorFileCaseInsensitive(
            activeGameMirrorDir,
            item.relPath,
          );
          if (localFile) {
            const sizeMatches =
              Number(item.file.size) === localFile.bytes.byteLength;
            const md5Matches =
              sizeMatches &&
              Boolean(item.file.md5Checksum) &&
              md5Hex(localFile.bytes) === item.file.md5Checksum!.toLowerCase();

            if (md5Matches) {
              readyFiles.set(item.relPath, localFile.bytes);
            } else {
              const remoteMs = item.file.modifiedTime
                ? Date.parse(item.file.modifiedTime)
                : 0;
              if (remoteMs > 0 && localFile.lastModified > remoteMs + 5000) {
                // Local disk has a newer save (e.g. played locally / native DOSBox) -> keep & sync up to Drive
                readyFiles.set(item.relPath, localFile.bytes);
                toPushLocalNewer.push({ item, bytes: localFile.bytes });
              } else {
                // Google Drive is newer -> pull into local mirror folder
                toDownload.push(item);
              }
            }
          } else {
            toDownload.push(item);
          }
        }

        if (toDownload.length > 0) {
          let downloaded = 0;
          const total = toDownload.length;
          onProgress?.({
            phase: "downloading",
            loaded: 0,
            total,
            message: `Google Drive → 로컬 폴더로 내려받는 중... (${total}개)`,
          });

          await runWithConcurrency(toDownload, 6, async (item) => {
            const bytes = await downloadDriveFileBytes(item.file.id);
            readyFiles.set(item.relPath, bytes);
            await writeMirrorFileCaseInsensitive(
              activeGameMirrorDir,
              item.relPath,
              bytes,
              { backupInitial: false },
            );
            downloaded += 1;
            onProgress?.({
              phase: "downloading",
              loaded: downloaded,
              total,
              message: `Google Drive → 로컬 폴더 저장 중... (${item.relPath})`,
            });
          });
        }

        if (toPushLocalNewer.length > 0) {
          let pushed = 0;
          const total = toPushLocalNewer.length;
          onProgress?.({
            phase: "restoring-saves",
            loaded: 0,
            total,
            message: `로컬 최신 파일 → Google Drive 동기화 중... (${total}개)`,
          });

          await runWithConcurrency(toPushLocalNewer, 4, async ({ item, bytes }) => {
            let previousBytes: Uint8Array | undefined;
            if (!isMetadataOrCoverFile(item.relPath)) {
              try {
                previousBytes = await downloadDriveFileBytes(item.file.id);
              } catch {
                // Ignore if previous remote version cannot be fetched
              }
            }
            const updatedMeta = await updateDriveFileBytes(
              item.file.id,
              bytes,
              guessMimeType(item.relPath),
            );
            remoteFilesByUpperPath.set(item.relPath.toUpperCase(), {
              relPath: item.relPath,
              file: updatedMeta,
            });
            lastKnownRemoteBytesByUpperPath.set(
              item.relPath.toUpperCase(),
              bytes.slice(),
            );
            if (!isMetadataOrCoverFile(item.relPath)) {
              await recordDriveSaveHistory({
                gameId: game.id,
                gameTitle: game.title,
                folderId,
                relPath: item.relPath,
                fileId: updatedMeta.id,
                action: "mirror-sync",
                size: bytes.byteLength,
                md5: (updatedMeta.md5Checksum || md5Hex(bytes)).toLowerCase(),
                bytes,
                previousSize: previousBytes?.byteLength,
                previousMd5: previousBytes
                  ? md5Hex(previousBytes).toLowerCase()
                  : undefined,
                previousBytes,
                userEmail: getGoogleUserProfile()?.email,
                note: "로컬 캐시 폴더 최신 파일 자동 동기화",
              });
            }
            pushed += 1;
            onProgress?.({
              phase: "restoring-saves",
              loaded: pushed,
              total,
              message: `로컬 최신 파일 → Google Drive 동기화 중... (${item.relPath})`,
            });
          });
        }
      } else {
        // Default: browser IndexedDB local cache
        const localCache = await getCachedDriveGameFiles(game.id);

        for (const item of gameEntries) {
          const cached = localCache.get(item.relPath);
          if (isCacheFresh(cached, item.file) && cached) {
            readyFiles.set(item.relPath, cached.bytes);
          } else {
            toDownload.push(item);
          }
        }

        if (toDownload.length > 0) {
          let downloaded = 0;
          const total = toDownload.length;
          onProgress?.({
            phase: "downloading",
            loaded: 0,
            total,
            message: `Google Drive에서 파일 내려받는 중... (${total}개)`,
          });

          await runWithConcurrency(toDownload, 6, async (item) => {
            const bytes = await downloadDriveFileBytes(item.file.id);
            readyFiles.set(item.relPath, bytes);
            await putCachedDriveFile({
              gameId: game.id,
              relPath: item.relPath,
              fileId: item.file.id,
              md5Checksum: item.file.md5Checksum,
              modifiedTime: item.file.modifiedTime,
              size: bytes.byteLength,
              bytes,
            });
            downloaded += 1;
            onProgress?.({
              phase: "downloading",
              loaded: downloaded,
              total,
              message: `Google Drive → 로컬 캐시 다운로드 중... (${item.relPath})`,
            });
          });
        }
      }

      onProgress?.({
        phase: "extracting",
        loaded: 0,
        total: gameEntries.length,
        message:
          toDownload.length === 0
            ? activeGameMirrorDir
              ? "로컬 캐시 폴더에서 DOS 디스크로 불러오는 중..."
              : "로컬 캐시에서 DOS 디스크로 불러오는 중..."
            : "DOS 가상 디스크에 배치하는 중...",
      });

      let mounted = 0;
      for (const item of gameEntries) {
        const bytes = readyFiles.get(item.relPath);
        if (!bytes) continue;
        if (!lastKnownRemoteBytesByUpperPath.has(item.relPath.toUpperCase())) {
          lastKnownRemoteBytesByUpperPath.set(
            item.relPath.toUpperCase(),
            bytes.slice(),
          );
        }
        writeFileToDosFs(dosFs, item.relPath, bytes);
        mounted += 1;
        if (mounted === gameEntries.length || mounted % 20 === 0) {
          onProgress?.({
            phase: "extracting",
            loaded: mounted,
            total: gameEntries.length,
          });
        }
      }
      dosFs.chdir?.("/");
    },

    async saveFile(relPath: string, bytes: Uint8Array) {
      const cleanRel = relPath.replace(/^\/+/, "");
      const upperKey = cleanRel.toUpperCase();
      const existing = remoteFilesByUpperPath.get(upperKey);
      const finalRelPath = existing?.relPath || cleanRel;

      // Capture previous remote bytes before overwriting for local rollback history
      let previousBytes = lastKnownRemoteBytesByUpperPath.get(
        finalRelPath.toUpperCase(),
      );
      if (!previousBytes && existing && !activeGameMirrorDir) {
        const cachedPrev = await getCachedDriveFile(game.id, finalRelPath);
        if (cachedPrev?.bytes) {
          previousBytes = cachedPrev.bytes;
        }
      }

      // 1. Persist locally first (real local mirror folder if configured, otherwise IndexedDB)
      if (activeGameMirrorDir) {
        await writeMirrorFileCaseInsensitive(
          activeGameMirrorDir,
          finalRelPath,
          bytes,
          { backupInitial: true },
        );
      } else {
        await putCachedDriveFile({
          gameId: game.id,
          relPath: finalRelPath,
          fileId: existing?.file.id || "",
          md5Checksum: undefined,
          modifiedTime: new Date().toISOString(),
          size: bytes.byteLength,
          bytes,
        });
      }

      // 2. Push changed file back to the user's Google Drive
      const parts = finalRelPath.split("/").filter(Boolean);
      const fileName = parts.pop()!;
      const mime = guessMimeType(fileName);
      let updatedMeta: DriveFileMeta;

      if (existing) {
        await ensureInitialBackup(existing, parts, fileName);
        updatedMeta = await updateDriveFileBytes(existing.file.id, bytes, mime);
      } else {
        const parentId =
          parts.length > 0
            ? await ensureDriveFolderPath(folderId, parts, subfolderIdCache)
            : folderId;
        updatedMeta = await uploadNewDriveFile(parentId, fileName, bytes, mime);
      }

      // 3. Refresh in-memory map & IndexedDB metadata if not using disk mirror
      remoteFilesByUpperPath.set(finalRelPath.toUpperCase(), {
        relPath: finalRelPath,
        file: updatedMeta,
      });
      lastKnownRemoteBytesByUpperPath.set(
        finalRelPath.toUpperCase(),
        bytes.slice(),
      );

      if (!activeGameMirrorDir) {
        await putCachedDriveFile({
          gameId: game.id,
          relPath: finalRelPath,
          fileId: updatedMeta.id,
          md5Checksum: updatedMeta.md5Checksum,
          modifiedTime: updatedMeta.modifiedTime,
          size: bytes.byteLength,
          bytes,
        });
      }

      // 4. Record local upload history snapshot (last 50 entries) for safe rollback
      if (!isMetadataOrCoverFile(finalRelPath)) {
        await recordDriveSaveHistory({
          gameId: game.id,
          gameTitle: game.title,
          folderId,
          relPath: finalRelPath,
          fileId: updatedMeta.id,
          action: "auto-save",
          size: bytes.byteLength,
          md5: (updatedMeta.md5Checksum || md5Hex(bytes)).toLowerCase(),
          bytes,
          previousSize: previousBytes?.byteLength,
          previousMd5: previousBytes
            ? md5Hex(previousBytes).toLowerCase()
            : undefined,
          previousBytes,
          userEmail: getGoogleUserProfile()?.email,
        });
      }

      return { relPath: finalRelPath };
    },

    syncAfterExternalRestore(relPath, bytes, meta) {
      const cleanRel = relPath.replace(/^\/+/, "");
      const upper = cleanRel.toUpperCase();
      lastKnownRemoteBytesByUpperPath.set(upper, bytes.slice());
      if (meta) {
        const existing = remoteFilesByUpperPath.get(upper);
        remoteFilesByUpperPath.set(upper, {
          relPath: existing?.relPath || cleanRel,
          file: {
            id: meta.id,
            name: meta.name || cleanRel.split("/").pop() || cleanRel,
            mimeType: existing?.file.mimeType || guessMimeType(cleanRel),
            md5Checksum: meta.md5Checksum,
            modifiedTime: meta.modifiedTime,
            size: String(bytes.byteLength),
          },
        });
      }
    },

    async readSavedFile(relPath: string): Promise<Uint8Array | null> {
      const cleanRel = relPath.replace(/^\/+/, "");
      if (activeGameMirrorDir) {
        const mirrored = await readMirrorFileCaseInsensitive(
          activeGameMirrorDir,
          cleanRel,
        );
        if (mirrored) return mirrored.bytes;
      }

      const exact = await getCachedDriveFile(game.id, cleanRel);
      if (exact) return exact.bytes;

      const allCached = await getCachedDriveGameFiles(game.id);
      const upper = cleanRel.toUpperCase();
      for (const [key, item] of allCached.entries()) {
        if (key.toUpperCase() === upper) {
          return item.bytes;
        }
      }
      return null;
    },

    async resetSaves(): Promise<{ message: string }> {
      const backupRoot = await findDriveFolderByName(
        ".initial-backup",
        folderId,
      );
      if (!backupRoot) {
        throw new Error(
          "Google Drive에 초기 세이브 백업(.initial-backup)이 아직 없습니다.",
        );
      }

      const backupEntries = await listDriveFolderTreeRecursive(backupRoot.id, {
        includeHidden: true,
      });
      if (backupEntries.length === 0) {
        throw new Error("복원할 초기 백업 파일이 없습니다.");
      }

      const currentTree = await listDriveFolderTreeRecursive(folderId);
      const currentByUpper = new Map<string, DriveTreeEntry>();
      for (const item of currentTree) {
        currentByUpper.set(item.relPath.toUpperCase(), item);
      }

      for (const backup of backupEntries) {
        const backupBytes = await downloadDriveFileBytes(backup.file.id);
        const existing = currentByUpper.get(backup.relPath.toUpperCase());
        const mime = guessMimeType(backup.relPath);
        if (existing) {
          await updateDriveFileBytes(existing.file.id, backupBytes, mime);
        } else {
          const parts = backup.relPath.split("/").filter(Boolean);
          const fileName = parts.pop()!;
          const parentId =
            parts.length > 0
              ? await ensureDriveFolderPath(folderId, parts, subfolderIdCache)
              : folderId;
          await uploadNewDriveFile(parentId, fileName, backupBytes, mime);
        }
        if (activeGameMirrorDir) {
          await writeMirrorFileCaseInsensitive(
            activeGameMirrorDir,
            backup.relPath,
            backupBytes,
            { backupInitial: false },
          );
        }
      }

      await deleteCachedDriveGame(game.id);

      return {
        message: activeGameMirrorDir
          ? "로컬 폴더와 Google Drive 세이브가 초기 상태로 복원되었습니다. 런처에서 다시 실행하세요."
          : "Google Drive 세이브가 초기 상태로 복원되었습니다. 런처에서 다시 실행하세요.",
      };
    },
  };
}

export const googleDriveSourceProvider: GameSourceProvider = {
  id: "google-drive",
  label: "Google Drive",
  sourceType: "google-drive",

  async listGames(): Promise<GameCatalogResult> {
    if (!getGoogleAuthSession()) {
      await connectGoogleDriveAccount();
    }
    const scanned = await scanGoogleDriveGames();
    return {
      sourceType: "google-drive",
      displayDir: scanned.displayDir,
      games: scanned.games,
    };
  },

  createRuntimeSource(game: GameConfig): GameRuntimeSource {
    return createGoogleDriveRuntimeSource(game);
  },
};

export { clearAllDriveCache, deleteCachedDriveGame };
