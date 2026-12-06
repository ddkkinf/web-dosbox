/* eslint-disable @typescript-eslint/no-explicit-any */
import { writeDosFsFileCaseInsensitive } from "../dos/dos-fs";
import {
  IdbFileSystem,
  createIdbFileSystem,
} from "../fs/create-idb-file-system";

/**
 * Reusable IndexedDB-backed save adapter shared by read-only or single-archive sources
 * (custom-zip, local-zip, and webkitdirectory fallback).
 */
export class IdbSaveStorage {
  private dbPromise: Promise<IdbFileSystem> | null = null;

  constructor(
    private readonly dbName: string,
    private readonly defaultSaveFile?: string,
  ) {}

  private getDb(): Promise<IdbFileSystem> {
    if (!this.dbPromise) {
      this.dbPromise = createIdbFileSystem(this.dbName, 1);
    }
    return this.dbPromise;
  }

  async restoreToDosFs(dosFs: any): Promise<void> {
    const db = await this.getDb();
    const savedEntries = await db.loadAll();
    if (savedEntries.length > 0) {
      for (const item of savedEntries) {
        writeDosFsFileCaseInsensitive(dosFs, item.key, item.data);
      }
      return;
    }

    if (this.defaultSaveFile) {
      const saveFileBody = await db.load(this.defaultSaveFile);
      if (saveFileBody) {
        writeDosFsFileCaseInsensitive(dosFs, this.defaultSaveFile, saveFileBody);
      }
    }
  }

  async saveFile(
    relPath: string,
    bytes: Uint8Array,
  ): Promise<{ relPath: string }> {
    const db = await this.getDb();
    await db.save(relPath, bytes);
    return { relPath };
  }

  async readFile(relPath: string): Promise<Uint8Array | null> {
    const db = await this.getDb();
    return db.load(relPath);
  }

  async reset(): Promise<{ message: string }> {
    const db = await this.getDb();
    await db.clear();
    return {
      message: "세이브 파일이 삭제되었습니다. 다시 실행하면 적용됩니다.",
    };
  }
}
