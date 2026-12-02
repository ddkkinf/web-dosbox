export type GameSourceType =
  | "local-dir"
  | "browser-dir"
  | "local-zip"
  | "custom-zip";

export interface GameConfig {
  id: string;
  title: string;
  originalTitle?: string;
  version?: string;
  releaseYear?: number;
  developer?: string;
  genre?: string;
  description?: string;
  gameFile: string; // '/api/local-games/<id>/bundle' | '/api/local-games/<id>/archive.zip' | blob URL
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

export interface LocalGamesResponse {
  gamesDir: string;
  displayDir: string;
  games: GameConfig[];
  isStaticHost?: boolean;
}

export async function fetchLocalGames(): Promise<LocalGamesResponse> {
  try {
    const res = await fetch("/api/local-games", { cache: "no-store" });
    const contentType = res.headers.get("content-type") || "";
    if (res.ok && contentType.includes("application/json")) {
      return (await res.json()) as LocalGamesResponse;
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

export async function uploadLocalGameFile(
  gameId: string,
  relPath: string,
  bytes: Uint8Array,
): Promise<{ ok: boolean; savedPath: string; relPath: string }> {
  const encodedId = encodeURIComponent(gameId);
  const encodedPath = encodeURIComponent(relPath);
  const res = await fetch(`/api/local-games/${encodedId}/files?path=${encodedPath}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/octet-stream",
    },
    body: bytes as unknown as BodyInit,
  });
  if (!res.ok) {
    throw new Error(`로컬 파일 저장 실패 (HTTP ${res.status})`);
  }
  return (await res.json()) as { ok: boolean; savedPath: string; relPath: string };
}

export async function resetLocalGameFiles(gameId: string): Promise<void> {
  const encodedId = encodeURIComponent(gameId);
  const res = await fetch(`/api/local-games/${encodedId}/reset`, {
    method: "POST",
  });
  if (!res.ok) {
    throw new Error(`로컬 세이브 초기화 실패 (HTTP ${res.status})`);
  }
}
