/* eslint-disable @typescript-eslint/no-explicit-any */
import { GameConfig } from "../../config/games";
import {
  readDosFsFileCaseInsensitive,
  writeDosFsFileCaseInsensitive,
} from "../dos-fs";
import {
  applyFixMenuCursorWarp,
  restoreOriginalMenuCursorWarp,
} from "./fix-cursor-warp";
import {
  applyFixMenuMouseBounds,
  restoreOriginalMenuMouseBounds,
} from "./fix-menu-bounds";
import { applyFixMenuOutsideClickRestore } from "./fix-menu-restore";
import { applyFixOplDetectTimeout } from "./fix-opl-detect";
import { getHighRewardMouseYScale } from "./fix-vertical-scale";

/**
 * Individual High Reward compatibility fixes.
 * With Pointer Lock (relative mouse mode) active, native SetMousePos (menu cursor warp)
 * and SetMouseBounds (dropdown clamping) work accurately like real DOS, so those two
 * legacy unlocked-mode overrides are disabled by default.
 */
export const HIGH_REWARD_FIX_FLAGS = {
  verticalLetterboxScale: true,
  menuMouseBounds: false,
  menuCursorWarp: false,
  menuOutsideClickRestore: true,
  oplDetectTimeout: true,
};

export function isHighRewardGame(game: GameConfig): boolean {
  return (
    game.id.toLowerCase().includes("high_reward") ||
    game.title.includes("하이리워드") ||
    (game.originalTitle?.toLowerCase().includes("high reward") ?? false) ||
    game.entry.toLowerCase().includes("hr.bat")
  );
}

export function resolveHighRewardMouseYScale(game: GameConfig): number {
  if (
    !isHighRewardGame(game) ||
    !HIGH_REWARD_FIX_FLAGS.verticalLetterboxScale
  ) {
    return game.mouseYScale ?? 1;
  }
  return getHighRewardMouseYScale(game);
}

/**
 * Runs High Reward-only in-memory fixes on DOSBox MEMFS (never touches disk files).
 * Returns the list of fix names actually applied.
 */
export function applyHighRewardFixes(
  dosFs: any,
  game: GameConfig,
  options?: { unlockedMouseMode?: boolean },
): string[] {
  if (!isHighRewardGame(game)) {
    return [];
  }

  const applied: string[] = [];
  const useMenuMouseBounds =
    HIGH_REWARD_FIX_FLAGS.menuMouseBounds || Boolean(options?.unlockedMouseMode);
  const useMenuCursorWarp =
    HIGH_REWARD_FIX_FLAGS.menuCursorWarp || Boolean(options?.unlockedMouseMode);

  const found = readDosFsFileCaseInsensitive(dosFs, "MAIN.EXE");
  if (found) {
    const bytes = found.bytes;
    let mainModified = false;

    if (useMenuMouseBounds) {
      if (applyFixMenuMouseBounds(bytes)) {
        applied.push("menuMouseBounds");
        mainModified = true;
      }
    } else if (restoreOriginalMenuMouseBounds(bytes)) {
      applied.push("restoreMenuMouseBounds");
      mainModified = true;
    }

    if (useMenuCursorWarp) {
      if (applyFixMenuCursorWarp(bytes)) {
        applied.push("menuCursorWarp");
        mainModified = true;
      }
    } else if (restoreOriginalMenuCursorWarp(bytes)) {
      applied.push("restoreMenuCursorWarp");
      mainModified = true;
    }

    if (
      HIGH_REWARD_FIX_FLAGS.menuOutsideClickRestore &&
      applyFixMenuOutsideClickRestore(bytes)
    ) {
      applied.push("menuOutsideClickRestore");
      mainModified = true;
    }

    if (mainModified) {
      writeDosFsFileCaseInsensitive(dosFs, found.relPath, bytes);
    }
  }

  if (HIGH_REWARD_FIX_FLAGS.oplDetectTimeout) {
    const ctmidi = readDosFsFileCaseInsensitive(dosFs, "ATTK.MID");
    if (ctmidi && applyFixOplDetectTimeout(ctmidi.bytes)) {
      writeDosFsFileCaseInsensitive(dosFs, ctmidi.relPath, ctmidi.bytes);
      applied.push("oplDetectTimeout");
    }
  }

  if (applied.length > 0) {
    console.info("[HighReward] Applied runtime fixes:", applied.join(", "));
  }

  return applied;
}
