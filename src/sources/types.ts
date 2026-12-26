/* eslint-disable @typescript-eslint/no-explicit-any */

export type GameSourceType =
  | "local-dir"
  | "browser-dir"
  | "local-zip"
  | "custom-zip"
  | "google-drive";

export interface GameConfig {
  id: string;
  title: string;
  originalTitle?: string;
  version?: string;
  releaseYear?: number;
  developer?: string;
  genre?: string;
  description?: string;
  gameFile: string; // '/api/local-games/<id>/bundle' | 'browser-dir://<id>' | 'gdrive://<folderId>' | blob URL
  entry: string; // e.g. 'KOEI.COM' or 'PLAY.BAT'
  executables?: string[];
  saveFile?: string; // e.g. 'KOUKAI2.DAT'
  cycles?: number | string;
  useMouse?: boolean;
  mouseYScale?: number;
  coverImage?: string;
  badge?: string;
  group?: string;
  category?: string;
  sourceType?: GameSourceType;
  localPath?: string;
  totalSize?: number;
}

export interface MountProgress {
  phase: "downloading" | "extracting" | "restoring-saves";
  loaded?: number;
  total?: number;
  message?: string;
}

/**
 * Runtime contract consumed by the DOSBox emulator (Game.tsx).
 * Completely decouples game execution from where game files and saves live
 * (local dev server, browser File System Access API, Google Drive, custom ZIP, etc.).
 */
export interface GameRuntimeSource {
  /** Human-readable storage label used in UI toasts (e.g. "로컬 폴더", "브라우저 저장소", "Google Drive") */
  readonly storageLabel: string;
  /** Debounce interval (ms) before persisting detected MEMFS file changes */
  readonly syncDebounceMs?: number;
  /** Whether cover.png captures can be saved directly back to this source */
  readonly canSaveCoverDirectly: boolean;

  /** Loads game files (and any persisted saves) into js-dos virtual MEMFS ("/") */
  mountToDosFs(
    dosFs: any,
    onProgress?: (progress: MountProgress) => void,
  ): Promise<void>;

  /** Persists a modified file (save file, cover.png, etc.) back to the backing store */
  saveFile(relPath: string, bytes: Uint8Array): Promise<{ relPath: string }>;

  /** Fallback lookup for a persisted save file when not present in live MEMFS */
  readSavedFile?(relPath: string): Promise<Uint8Array | null>;

  /** Restores saves to their initial state */
  resetSaves(): Promise<{ message: string }>;

  /** Updates in-memory sync state when a save file is externally restored (e.g. rollback) */
  syncAfterExternalRestore?(
    relPath: string,
    bytes: Uint8Array,
    meta?: { id: string; name?: string; md5Checksum?: string; modifiedTime?: string },
  ): void;

  /** Optional cleanup hook called when the game session unmounts */
  dispose?(): void;
}

export interface GameCatalogResult {
  sourceType: GameSourceType;
  displayDir: string;
  games: GameConfig[];
  isStaticHost?: boolean;
}

/**
 * Catalog-level provider interface for Launcher UI.
 * New remote/cloud backends (such as Google Drive) implement this interface
 * and plug directly into Launcher + App without touching Game.tsx.
 */
export interface GameSourceProvider {
  readonly id: string;
  readonly label: string;
  readonly sourceType: GameSourceType;
  listGames(): Promise<GameCatalogResult>;
  createRuntimeSource(game: GameConfig): GameRuntimeSource;
}

export interface LaunchGameSession {
  game: GameConfig;
  source: GameRuntimeSource;
  /** Selected emulator core ID (defaults to DEFAULT_DOS_CORE_ID / "js-dos") */
  coreId?: string;
}
