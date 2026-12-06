/* eslint-disable @typescript-eslint/no-explicit-any */
import { IdbSaveStorage } from "./idb-save-storage";
import {
  GameConfig,
  GameRuntimeSource,
  LaunchGameSession,
  MountProgress,
} from "./types";

function resolveZipUrl(gameFile: string): string {
  if (
    gameFile.startsWith("blob:") ||
    gameFile.startsWith("http:") ||
    gameFile.startsWith("https:") ||
    gameFile.startsWith("/") ||
    gameFile.startsWith("./")
  ) {
    return gameFile;
  }
  return `/static/game/${gameFile}`;
}

export function createCustomZipRuntimeSource(
  game: GameConfig,
): GameRuntimeSource {
  const idbStorage = new IdbSaveStorage(game.id, game.saveFile || "SAVE.DAT");

  return {
    storageLabel: "브라우저 저장소",
    syncDebounceMs: 450,
    canSaveCoverDirectly: false,

    async mountToDosFs(
      dosFs: any,
      onProgress?: (progress: MountProgress) => void,
    ) {
      onProgress?.({
        phase: "extracting",
        message: "ZIP 게임 파일을 압축 해제하는 중...",
      });
      await dosFs.extract(resolveZipUrl(game.gameFile));
      onProgress?.({
        phase: "restoring-saves",
        message: "저장된 세이브를 복원하는 중...",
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

export function createCustomZipLaunchSession(
  file: File,
  title: string,
  entry: string,
): LaunchGameSession {
  const objectUrl = URL.createObjectURL(file);
  const game: GameConfig = {
    id: `custom_${Date.now()}`,
    title: title || file.name.replace(/\.zip$/i, ""),
    genre: "사용자 커스텀 게임",
    gameFile: objectUrl,
    entry: entry.trim() || "KOEI.COM",
    saveFile: "SAVE.DAT",
    description: `업로드 파일: ${file.name}`,
    badge: "커스텀 ZIP",
    sourceType: "custom-zip",
  };
  const baseSource = createCustomZipRuntimeSource(game);
  return {
    game,
    source: {
      ...baseSource,
      dispose() {
        URL.revokeObjectURL(objectUrl);
      },
    },
  };
}
