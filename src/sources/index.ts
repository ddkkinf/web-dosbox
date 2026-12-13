import { createBrowserDirRuntimeSource } from "./browser-dir-source";
import { createCustomZipRuntimeSource } from "./custom-zip-source";
import { createGoogleDriveRuntimeSource } from "./google-drive-source";
import { createLocalServerRuntimeSource } from "./local-server-source";
import { GameConfig, GameRuntimeSource } from "./types";

export * from "./types";
export * from "./game-metadata";
export * from "./local-server-source";
export * from "./browser-dir-source";
export * from "./custom-zip-source";
export * from "./google-drive/auth";
export * from "./google-drive/local-mirror";
export * from "./google-drive/save-history";
export * from "./google-drive-source";

/**
 * Resolves the concrete GameRuntimeSource adapter for a given GameConfig.
 * Adding a new backend only requires adding its adapter and registering its sourceType here.
 */
export function resolveRuntimeSource(game: GameConfig): GameRuntimeSource {
  switch (game.sourceType) {
    case "local-dir":
    case "local-zip":
      return createLocalServerRuntimeSource(game);
    case "browser-dir":
      return createBrowserDirRuntimeSource(game);
    case "google-drive":
      return createGoogleDriveRuntimeSource(game);
    case "custom-zip":
    default:
      return createCustomZipRuntimeSource(game);
  }
}
