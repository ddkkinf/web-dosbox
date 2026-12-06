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
export function applyHighRewardFixes(dosFs: any, game: GameConfig): string[] {
  if (!isHighRewardGame(game)) {
    return [];
  }

  const found = readDosFsFileCaseInsensitive(dosFs, "MAIN.EXE");
  if (!found) {
    return [];
  }

  const bytes = found.bytes;
  const applied: string[] = [];

  if (HIGH_REWARD_FIX_FLAGS.menuMouseBounds) {
    if (applyFixMenuMouseBounds(bytes)) {
      applied.push("menuMouseBounds");
    }
  } else if (restoreOriginalMenuMouseBounds(bytes)) {
    applied.push("restoreMenuMouseBounds");
  }

  if (HIGH_REWARD_FIX_FLAGS.menuCursorWarp) {
    if (applyFixMenuCursorWarp(bytes)) {
      applied.push("menuCursorWarp");
    }
  } else if (restoreOriginalMenuCursorWarp(bytes)) {
    applied.push("restoreMenuCursorWarp");
  }

  if (
    HIGH_REWARD_FIX_FLAGS.menuOutsideClickRestore &&
    applyFixMenuOutsideClickRestore(bytes)
  ) {
    applied.push("menuOutsideClickRestore");
  }

  if (applied.length > 0) {
    writeDosFsFileCaseInsensitive(dosFs, found.relPath, bytes);
    console.info("[HighReward] Applied runtime fixes:", applied.join(", "));
  }

  return applied;
}
