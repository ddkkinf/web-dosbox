/* eslint-disable @typescript-eslint/no-explicit-any */

export interface CollectedVfsFile {
  path: string;
  contents: Uint8Array;
}

export interface VfsCollector {
  /** Adapter object compatible with GameRuntimeSource.mountToDosFs(dosFs) */
  readonly dosFs: any;
  /** Returns all collected files with normalized relative paths (no leading slash) */
  getFiles(): CollectedVfsFile[];
  /** Reads a file case-insensitively */
  readFile(relPath: string): Uint8Array | null;
  /** Writes or overwrites a file */
  writeFile(relPath: string, bytes: Uint8Array): void;
}

function normalizeRelPath(inputPath: string): string {
  return inputPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
}

function cloneBytes(data: Uint8Array | ArrayBufferView | ArrayBuffer): Uint8Array {
  if (data instanceof Uint8Array) {
    return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data.slice(0));
  }
  return new Uint8Array(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
  );
}

/**
 * In-memory Emscripten MEMFS adapter that implements the subset of js-dos's
 * `dosFs` API used by all existing GameRuntimeSource implementations.
 *
 * This lets new emulator cores (e.g. DOSBox-X) reuse Local, Browser Directory,
 * Custom ZIP, and Google Drive sources without modifying any source class (OCP).
 */
export function createVfsCollector(): VfsCollector {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>([""]);

  const ensureParentDirs = (relPath: string) => {
    const parts = relPath.split("/");
    parts.pop();
    let acc = "";
    for (const part of parts) {
      if (!part) continue;
      acc = acc ? `${acc}/${part}` : part;
      dirs.add(acc);
    }
  };

  const rawFs = {
    mkdir(dirPath: string) {
      const rel = normalizeRelPath(dirPath);
      if (dirs.has(rel)) {
        throw new Error(`EEXIST: ${dirPath}`);
      }
      dirs.add(rel);
    },
    analyzePath(targetPath: string) {
      const rel = normalizeRelPath(targetPath);
      const exists = files.has(rel) || dirs.has(rel);
      return { exists, path: "/" + rel };
    },
    unlink(targetPath: string) {
      const rel = normalizeRelPath(targetPath);
      files.delete(rel);
    },
    writeFile(targetPath: string, data: Uint8Array) {
      const rel = normalizeRelPath(targetPath);
      if (!rel) return;
      ensureParentDirs(rel);
      files.set(rel, cloneBytes(data));
    },
    readFile(targetPath: string) {
      const rel = normalizeRelPath(targetPath);
      const found = files.get(rel);
      if (!found) {
        throw new Error(`ENOENT: ${targetPath}`);
      }
      return found;
    },
    readdir(dirPath: string) {
      const rel = normalizeRelPath(dirPath);
      const prefix = rel ? `${rel}/` : "";
      const entries = new Set<string>([".", ".."]);

      for (const filePath of files.keys()) {
        if (!filePath.startsWith(prefix)) continue;
        const rest = filePath.slice(prefix.length);
        const slashIdx = rest.indexOf("/");
        entries.add(slashIdx === -1 ? rest : rest.slice(0, slashIdx));
      }
      for (const dir of dirs) {
        if (!dir || !dir.startsWith(prefix)) continue;
        const rest = dir.slice(prefix.length);
        if (!rest) continue;
        const slashIdx = rest.indexOf("/");
        entries.add(slashIdx === -1 ? rest : rest.slice(0, slashIdx));
      }
      return Array.from(entries);
    },
    stat(targetPath: string) {
      const rel = normalizeRelPath(targetPath);
      const isFile = files.has(rel);
      const isDir = !isFile && dirs.has(rel);
      if (!isFile && !isDir) {
        throw new Error(`ENOENT: ${targetPath}`);
      }
      return {
        mode: isDir ? 0o040755 : 0o100644,
        size: isFile ? files.get(rel)!.byteLength : 0,
        mtime: new Date(),
      };
    },
    isDir(mode: number) {
      return (mode & 0o170000) === 0o040000;
    },
    isFile(mode: number) {
      return (mode & 0o170000) === 0o100000;
    },
  };

  const dosFs = {
    fs: rawFs,
    createFile(absPath: string, data: Uint8Array) {
      rawFs.writeFile(absPath, data);
    },
    chdir() {
      // No-op for in-memory collector
    },
  };

  return {
    dosFs,
    getFiles() {
      const result: CollectedVfsFile[] = [];
      for (const [path, contents] of files.entries()) {
        result.push({ path, contents });
      }
      return result;
    },
    readFile(relPath: string) {
      const target = normalizeRelPath(relPath).toLowerCase();
      for (const [path, contents] of files.entries()) {
        if (path.toLowerCase() === target) {
          return contents;
        }
      }
      return null;
    },
    writeFile(relPath: string, bytes: Uint8Array) {
      rawFs.writeFile(relPath, bytes);
    },
  };
}
