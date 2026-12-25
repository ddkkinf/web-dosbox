/* eslint-disable @typescript-eslint/no-explicit-any */
import { GameConfig } from "../../config/games";
import {
  readDosFsFileCaseInsensitive,
  writeDosFsFileCaseInsensitive,
} from "../dos-fs";
import { matchesBytes, writeBytes } from "../high-reward/binary-utils";

// Startup sequence at code 0x003d (file offset 0x043d):
//   call 202Ch               (e8 ec 1f)       ; registers INT 33h callback + sets X/Y bounds
//   mov ax, 0013h; int 10h   (b8 13 00 cd 10) ; resets DOSBox mouse.max_x back to 639!
const SIG_MOUSE_INIT_ORDER_043D = [
  0xe8, 0xec, 0x1f, 0xb8, 0x13, 0x00, 0xcd, 0x10,
];

// Reordered startup sequence: set Mode 13h FIRST, then call 202Ch so INT 33h bounds stick.
//   mov ax, 0013h; int 10h   (b8 13 00 cd 10)
//   call 202Ch               (e8 e7 1f)       ; 0x0045 + 0x1fe7 = 0x202c
const PATCH_MOUSE_INIT_ORDER_043D = [
  0xb8, 0x13, 0x00, 0xcd, 0x10, 0xe8, 0xe7, 0x1f,
];

// Initial mouse bounds inside 202Ch at code 0x203e (file offset 0x243e):
//   INT 33h AX=07h CX=0, DX=0x0135 (309)
//   INT 33h AX=08h CX=0, DX=0x00B3 (179)
// In DOSBox unlocked absolute mouse mode (mobile touch / free cursor), DOSBox maps
// normalized [0..1] across [0..max_x] x [0..max_y], so 309/179 shifts touches up to
// -10px horizontally and -20px vertically. Setting 319/199 (same as PLAY.EXE's own
// post-battle reset at 0xf292) restores exact 1:1 coordinate tracking.
const SIG_INIT_MOUSE_BOUNDS_243E = [
  0xb8, 0x07, 0x00, 0x33, 0xc9, 0xba, 0x35, 0x01, 0xcd, 0x33,
  0xb8, 0x08, 0x00, 0x33, 0xc9, 0xba, 0xb3, 0x00, 0xcd, 0x33,
];

const PATCH_INIT_MOUSE_BOUNDS_243E = [
  0xb8, 0x07, 0x00, 0x33, 0xc9, 0xba, 0x3f, 0x01, 0xcd, 0x33,
  0xb8, 0x08, 0x00, 0x33, 0xc9, 0xba, 0xc7, 0x00, 0xcd, 0x33,
];

// Battle/map tile picker mouse bounds at code 0xf19c (file offset 0xf59c):
//   INT 33h AX=07h CX=0x0050 (80), DX=0x0127 (295)
//   INT 33h AX=08h CX=0,           DX=0x00AF (175)
// Keep CX=80 so left-sidebar taps still clamp safely to 80 (preventing sub ax, 80 underflow),
// while raising DX to 319/199 so DOSBox unlocked mode scales 1:1 across the 320x200 screen.
const SIG_TILE_PICKER_BOUNDS_F59C = [
  0xb8, 0x07, 0x00, 0xb9, 0x50, 0x00, 0xba, 0x27, 0x01, 0xcd, 0x33,
  0xb8, 0x08, 0x00, 0x33, 0xc9, 0xba, 0xaf, 0x00, 0xcd, 0x33,
];

const PATCH_TILE_PICKER_BOUNDS_F59C = [
  0xb8, 0x07, 0x00, 0xb9, 0x50, 0x00, 0xba, 0x3f, 0x01, 0xcd, 0x33,
  0xb8, 0x08, 0x00, 0x33, 0xc9, 0xba, 0xc7, 0x00, 0xcd, 0x33,
];

export function isPoksoSamGame(game: GameConfig): boolean {
  const idLower = game.id.toLowerCase();
  const titleNorm = game.title.replace(/\s+/g, "");
  const origLower = (game.originalTitle ?? "").toLowerCase();
  return (
    idLower.includes("pokso") ||
    titleNorm.includes("폭소삼국지") ||
    origLower.includes("pokso") ||
    game.entry.toUpperCase() === "PLAY.EXE"
  );
}

/**
 * Runs Pokso Samgukji (폭소삼국지) in-memory fixes on DOSBox MEMFS (never touches disk files).
 * Fixes 2x horizontal touch misalignment caused by PLAY.EXE calling INT 10h AX=0013h
 * immediately after setting INT 33h mouse bounds (which makes DOSBox reset max_x=639),
 * and aligns INT 33h max_x/max_y to 319x199 for accurate 1:1 touch/unlocked mouse tracking.
 */
export function applyPoksoSamFixes(dosFs: any, game: GameConfig): string[] {
  if (!isPoksoSamGame(game)) {
    return [];
  }

  const found = readDosFsFileCaseInsensitive(dosFs, "PLAY.EXE");
  if (!found) {
    return [];
  }

  const bytes = found.bytes;
  const applied: string[] = [];

  if (matchesBytes(bytes, 0x043d, SIG_MOUSE_INIT_ORDER_043D)) {
    writeBytes(bytes, 0x043d, PATCH_MOUSE_INIT_ORDER_043D);
    applied.push("mouseInitOrder");
  }

  if (matchesBytes(bytes, 0x243e, SIG_INIT_MOUSE_BOUNDS_243E)) {
    writeBytes(bytes, 0x243e, PATCH_INIT_MOUSE_BOUNDS_243E);
    applied.push("initMouseBounds");
  }

  if (matchesBytes(bytes, 0xf59c, SIG_TILE_PICKER_BOUNDS_F59C)) {
    writeBytes(bytes, 0xf59c, PATCH_TILE_PICKER_BOUNDS_F59C);
    applied.push("tilePickerMouseBounds");
  }

  if (applied.length > 0) {
    writeDosFsFileCaseInsensitive(dosFs, found.relPath, bytes);
    console.info("[PoksoSam] Applied runtime fixes:", applied.join(", "));
  }

  return applied;
}
