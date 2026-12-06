/* eslint-disable @typescript-eslint/no-explicit-any */
import { debounce } from "../utils/timing";

interface BundleFileEntry {
  path: string;
  offset: number;
  size: number;
}

interface BundleHeader {
  files: BundleFileEntry[];
}

export interface DosFsFileEntry {
  relPath: string;
  bytes: Uint8Array;
}

export interface WatchDosFsOptions {
  debounceMs?: number;
  pollIntervalMs?: number;
}

const SYSTEM_DIRS = new Set(["dev", "proc", "home", "tmp"]);
const SYSTEM_FILES = new Set(["state.fs"]);

function fnv1aHash(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Ensures all parent directories exist inside Emscripten MEMFS.
 */
export function ensureDosFsDir(rawFs: any, dirPath: string): void {
  const parts = dirPath.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts) {
    cur += "/" + part;
    try {
      rawFs.mkdir(cur);
    } catch {
      // Directory already exists
    }
  }
}

/**
 * Writes a single file into DOSBox MEMFS at "/<relPath>", creating intermediate directories as needed.
 */
export function writeFileToDosFs(
  dosFs: any,
  relPath: string,
  bytes: Uint8Array,
): void {
  const rawFs = dosFs?.fs;
  if (!rawFs) {
    throw new Error("DOSBox 파일시스템이 초기화되지 않았습니다.");
  }
  const cleanRel = relPath.replace(/^\/+/, "");
  const fullPath = "/" + cleanRel;
  const lastSlash = fullPath.lastIndexOf("/");
  if (lastSlash > 0) {
    ensureDosFsDir(rawFs, fullPath.slice(0, lastSlash));
  }
  if (rawFs.analyzePath(fullPath).exists) {
    rawFs.unlink(fullPath);
  }
  rawFs.writeFile(fullPath, bytes);
}

/**
 * Populates js-dos MEMFS at "/" from a list of relative file entries.
 */
export function writeFilesToDosFs(
  dosFs: any,
  files: Iterable<DosFsFileEntry>,
): void {
  for (const file of files) {
    writeFileToDosFs(dosFs, file.relPath, file.bytes);
  }
  dosFs.chdir?.("/");
}

/**
 * Unpacks the custom binary directory bundle format into js-dos MEMFS at "/".
 */
export function extractPackedBundleToDosFs(
  dosFs: any,
  buffer: ArrayBuffer,
): void {
  if (buffer.byteLength < 4) {
    throw new Error("유효하지 않은 게임 번들 데이터입니다.");
  }

  const view = new DataView(buffer);
  const headerLen = view.getUint32(0, true);
  const headerBytes = new Uint8Array(buffer, 4, headerLen);
  const headerJson = new TextDecoder("utf-8").decode(headerBytes);
  const header = JSON.parse(headerJson) as BundleHeader;

  const dataStart = 4 + headerLen;
  const emFs = dosFs.fs;

  for (const file of header.files) {
    const cleanRel = file.path.replace(/^\/+/, "");
    const absPath = "/" + cleanRel;
    if (emFs.analyzePath(absPath).exists) {
      emFs.unlink(absPath);
    }
    const slice = new Uint8Array(buffer, dataStart + file.offset, file.size);
    dosFs.createFile(absPath, slice);
  }

  dosFs.chdir("/");
}

interface FileSnapshot {
  mtimeMs: number;
  size: number;
  hash: number;
}

function listEmscriptenGameFiles(emFs: any): string[] {
  const found: string[] = [];

  function walk(dirPath: string, relPrefix: string) {
    let names: string[];
    try {
      names = emFs.readdir(dirPath);
    } catch {
      return;
    }

    for (const name of names) {
      if (name === "." || name === ".." || name.startsWith(".")) continue;
      if (!relPrefix && (SYSTEM_DIRS.has(name) || SYSTEM_FILES.has(name))) {
        continue;
      }

      const fullPath = dirPath === "/" ? `/${name}` : `${dirPath}/${name}`;
      const relPath = relPrefix ? `${relPrefix}/${name}` : name;

      try {
        const stat = emFs.stat(fullPath);
        if (emFs.isDir(stat.mode)) {
          walk(fullPath, relPath);
        } else if (emFs.isFile(stat.mode)) {
          found.push(relPath);
        }
      } catch {
        // Ignore transient FS errors
      }
    }
  }

  walk("/", "");
  return found;
}

/**
 * Watches all files in DOSBox's virtual C:\ drive ("/") and reports newly created or modified files.
 */
export function watchDosFsDirectoryChanges(
  dosFs: any,
  onChangedFiles: (changed: DosFsFileEntry[]) => void,
  options?: WatchDosFsOptions,
): () => void {
  const emFs = dosFs.fs;
  const snapshots = new Map<string, FileSnapshot>();
  const debounceMs = options?.debounceMs ?? 450;
  const pollIntervalMs = options?.pollIntervalMs ?? 500;

  // Record baseline before DOSBox starts modifying anything
  for (const relPath of listEmscriptenGameFiles(emFs)) {
    try {
      const fullPath = "/" + relPath;
      const stat = emFs.stat(fullPath);
      const bytes: Uint8Array = emFs.readFile(fullPath);
      snapshots.set(relPath, {
        mtimeMs: stat.mtime.getTime(),
        size: bytes.byteLength,
        hash: fnv1aHash(bytes),
      });
    } catch {
      // Ignore unreadable baseline entry
    }
  }

  const pendingPaths = new Set<string>();

  const flushChanges = debounce(() => {
    if (pendingPaths.size === 0) return;
    const toSync: DosFsFileEntry[] = [];

    for (const relPath of pendingPaths) {
      try {
        const fullPath = "/" + relPath;
        const stat = emFs.stat(fullPath);
        const bytes: Uint8Array = emFs.readFile(fullPath);
        const hash = fnv1aHash(bytes);
        const prev = snapshots.get(relPath);

        if (!prev || prev.size !== bytes.byteLength || prev.hash !== hash) {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          snapshots.set(relPath, {
            mtimeMs: stat.mtime.getTime(),
            size: copy.byteLength,
            hash,
          });
          toSync.push({ relPath, bytes: copy });
        } else {
          prev.mtimeMs = stat.mtime.getTime();
        }
      } catch {
        // File may have been temporary and deleted
      }
    }

    pendingPaths.clear();
    if (toSync.length > 0) {
      onChangedFiles(toSync);
    }
  }, debounceMs);

  const intervalId = window.setInterval(() => {
    const currentFiles = listEmscriptenGameFiles(emFs);
    for (const relPath of currentFiles) {
      try {
        const fullPath = "/" + relPath;
        const stat = emFs.stat(fullPath);
        const mtimeMs = stat.mtime.getTime();
        const prev = snapshots.get(relPath);

        if (!prev || prev.mtimeMs !== mtimeMs || prev.size !== stat.size) {
          pendingPaths.add(relPath);
        }
      } catch {
        // Ignore transient stat error
      }
    }

    if (pendingPaths.size > 0) {
      flushChanges();
    }
  }, pollIntervalMs);

  return () => {
    window.clearInterval(intervalId);
  };
}

/**
 * Case-insensitive file lookup & read from live Emscripten MEMFS.
 */
export function readDosFsFileCaseInsensitive(
  dosFs: any,
  relTarget: string,
): DosFsFileEntry | null {
  const emFs = dosFs.fs;
  const normalized = relTarget.replace(/^\/+/, "");
  const exactFull = "/" + normalized;

  if (emFs.analyzePath(exactFull).exists) {
    const bytes: Uint8Array = emFs.readFile(exactFull);
    return { relPath: normalized, bytes: new Uint8Array(bytes) };
  }

  const targetUpper = normalized.toUpperCase();
  const match = listEmscriptenGameFiles(emFs).find(
    (rel) => rel.toUpperCase() === targetUpper,
  );
  if (match) {
    const bytes: Uint8Array = emFs.readFile("/" + match);
    return { relPath: match, bytes: new Uint8Array(bytes) };
  }

  return null;
}

/**
 * Case-insensitive file overwrite in live Emscripten MEMFS.
 */
export function writeDosFsFileCaseInsensitive(
  dosFs: any,
  relTarget: string,
  bytes: Uint8Array,
): string {
  const emFs = dosFs.fs;
  const normalized = relTarget.replace(/^\/+/, "");
  const targetUpper = normalized.toUpperCase();

  const existing = listEmscriptenGameFiles(emFs).find(
    (rel) => rel.toUpperCase() === targetUpper,
  );
  const finalRel = existing || normalized;
  const fullPath = "/" + finalRel;

  if (emFs.analyzePath(fullPath).exists) {
    emFs.unlink(fullPath);
  }
  dosFs.createFile(fullPath, bytes);
  return finalRel;
}
