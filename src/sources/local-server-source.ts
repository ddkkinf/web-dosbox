/* eslint-disable @typescript-eslint/no-explicit-any */
import { extractPackedBundleToDosFs } from "../dos/dos-fs";
import { IdbSaveStorage } from "./idb-save-storage";
import {
  GameCatalogResult,
  GameConfig,
  GameRuntimeSource,
  GameSourceProvider,
  MountProgress,
} from "./types";

export interface LocalGamesApiResponse {
  gamesDir: string;
  displayDir: string;
  games: GameConfig[];
  isStaticHost?: boolean;
}

export async function fetchLocalServerGames(): Promise<LocalGamesApiResponse> {
  try {
    const res = await fetch("/api/local-games", { cache: "no-store" });
    const contentType = res.headers.get("content-type") || "";
    if (res.ok && contentType.includes("application/json")) {
      return (await res.json()) as LocalGamesApiResponse;
    }
  } catch {
    // Running on static host (e.g. GitHub Pages) without local dev server API
  }

  return {
    gamesDir: "",
    displayDir: "로컬 폴더를 선택하세요",
    games: [],
    isStaticHost: true,
  };
}

export async function uploadLocalServerGameFile(
  gameId: string,
  relPath: string,
  bytes: Uint8Array,
): Promise<{ ok: boolean; savedPath: string; relPath: string }> {
  const encodedId = encodeURIComponent(gameId);
  const encodedPath = encodeURIComponent(relPath);
  const res = await fetch(
    `/api/local-games/${encodedId}/files?path=${encodedPath}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
      },
      body: bytes as unknown as BodyInit,
    },
  );
  if (!res.ok) {
    throw new Error(`로컬 파일 저장 실패 (HTTP ${res.status})`);
  }
  return (await res.json()) as {
    ok: boolean;
    savedPath: string;
    relPath: string;
  };
}

export async function resetLocalServerGameFiles(gameId: string): Promise<void> {
  const encodedId = encodeURIComponent(gameId);
  const res = await fetch(`/api/local-games/${encodedId}/reset`, {
    method: "POST",
  });
  if (!res.ok) {
    throw new Error(`로컬 세이브 초기화 실패 (HTTP ${res.status})`);
  }
}

function resolveZipExtractUrl(gameFile: string): string {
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

export function createLocalServerRuntimeSource(
  game: GameConfig,
): GameRuntimeSource {
  // Local dev server directory: direct bundle fetch + direct file sync
  if (game.sourceType === "local-dir") {
    return {
      storageLabel: "로컬 폴더",
      syncDebounceMs: 450,
      canSaveCoverDirectly: true,

      async mountToDosFs(
        dosFs: any,
        onProgress?: (progress: MountProgress) => void,
      ) {
        onProgress?.({
          phase: "downloading",
          message: "로컬 게임 파일을 불러오는 중...",
        });
        const res = await fetch(game.gameFile, { cache: "no-store" });
        if (!res.ok) {
          throw new Error(`게임 파일 번들 로드 실패 (HTTP ${res.status})`);
        }
        const buffer = await res.arrayBuffer();
        onProgress?.({
          phase: "extracting",
          message: "DOS 가상 디스크에 배치하는 중...",
        });
        extractPackedBundleToDosFs(dosFs, buffer);
      },

      async saveFile(relPath: string, bytes: Uint8Array) {
        const res = await uploadLocalServerGameFile(game.id, relPath, bytes);
        return { relPath: res.relPath };
      },

      async resetSaves() {
        await resetLocalServerGameFiles(game.id);
        return {
          message:
            "로컬 세이브가 초기 상태로 복원되었습니다. 런처에서 다시 실행하세요.",
        };
      },
    };
  }

  // Local ZIP served by dev server (read-only archive + IndexedDB save persistence)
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
        message: "ZIP 압축을 푸는 중...",
      });
      await dosFs.extract(resolveZipExtractUrl(game.gameFile));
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

export const localServerSourceProvider: GameSourceProvider = {
  id: "local-server",
  label: "로컬 개발 서버",
  sourceType: "local-dir",

  async listGames(): Promise<GameCatalogResult> {
    const data = await fetchLocalServerGames();
    return {
      sourceType: "local-dir",
      displayDir: data.displayDir || "~/games/dos-box",
      games: data.games,
      isStaticHost: data.isStaticHost,
    };
  },

  createRuntimeSource(game: GameConfig): GameRuntimeSource {
    return createLocalServerRuntimeSource(game);
  },
};
