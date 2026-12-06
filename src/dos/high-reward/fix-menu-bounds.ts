import { matchesBytes, writeBytes } from "./binary-utils";

const SIG_SET_MOUSE_BOUNDS_1DB30 = [
  0x55, 0x8b, 0xec, 0x83, 0xec, 0x20, 0x56, 0x57, 0x1e, 0xb8, 0xdc, 0x3c,
  0x8e, 0xd8, 0x8b, 0x76, 0x06, 0x8b, 0x7e, 0x08,
  0xc7, 0x46, 0xf0, 0x07, 0x00, // mov word [bp-10h], 7 (INT 33h AX=07h)
];

const SIG_SET_MOUSE_BOUNDS_1DB54 = [
  0x16, 0x8d, 0x46, 0xe0, 0x50, 0x16, 0x8d, 0x46, 0xf0, 0x50,
  0x6a, 0x33, 0x9a, 0x45, 0x27, 0x00, 0x00, // int86(0x33)
  0xc7, 0x46, 0xf0, 0x08, 0x00, // mov word [bp-10h], 8 (INT 33h AX=08h)
];

// Original SetMouseBounds instructions (restricts mouse cursor to [x..x+w, y+40..y+h+40])
const ORIG_BOUNDS_X_1DB49 = [
  0x89, 0x76, 0xf4, // mov [bp-0ch], si (cx = x)
  0x8b, 0xc6, // mov ax, si
  0x03, 0x46, 0x0a, // add ax, [bp+0ah] (+ w)
  0x89, 0x46, 0xf6, // mov [bp-0ah], ax (dx = x + w)
];

const ORIG_BOUNDS_Y_1DB6A = [
  0x8d, 0x45, 0x28, // lea ax, [di+28h] (y + 40)
  0x89, 0x46, 0xf4, // mov [bp-0ch], ax (cx = y + 40)
  0x8b, 0xc7, // mov ax, di
  0x03, 0x46, 0x0c, // add ax, [bp+0ch] (+ h)
  0x05, 0x28, 0x00, // add ax, 28h (+ 40)
  0x89, 0x46, 0xf6, // mov [bp-0ah], ax (dx = y + h + 40)
];

// Patched full-viewport bounds instructions (used only if unlocked absolute mouse mode is forced)
const PATCHED_BOUNDS_X_1DB49 = [
  0xc7, 0x46, 0xf4, 0x00, 0x00,
  0xc7, 0x46, 0xf6, 0x7f, 0x02,
  0x90,
];

const PATCHED_BOUNDS_Y_1DB6A = [
  0xc7, 0x46, 0xf4, 0x28, 0x00,
  0xc7, 0x46, 0xf6, 0xb7, 0x01,
  0x90, 0x90, 0x90, 0x90, 0x90, 0x90, 0x90,
];

/**
 * Fix 2 (legacy unlocked mode only): Keep INT 33h mouse bounds at full viewport [0..639, 40..439]
 * in SetMouseBounds (0x1db30). Not needed in Pointer Lock mode where native dropdown clamping works.
 */
export function applyFixMenuMouseBounds(bytes: Uint8Array): boolean {
  if (
    !matchesBytes(bytes, 0x1db30, SIG_SET_MOUSE_BOUNDS_1DB30) ||
    !matchesBytes(bytes, 0x1db54, SIG_SET_MOUSE_BOUNDS_1DB54)
  ) {
    return false;
  }

  writeBytes(bytes, 0x1db49, PATCHED_BOUNDS_X_1DB49);
  writeBytes(bytes, 0x1db6a, PATCHED_BOUNDS_Y_1DB6A);
  return true;
}

/**
 * Restores the original SetMouseBounds instructions in MEMFS if MAIN.EXE on disk
 * still carries the legacy full-viewport patch, so dropdown menus confine the cursor natively.
 */
export function restoreOriginalMenuMouseBounds(bytes: Uint8Array): boolean {
  if (
    !matchesBytes(bytes, 0x1db30, SIG_SET_MOUSE_BOUNDS_1DB30) ||
    !matchesBytes(bytes, 0x1db54, SIG_SET_MOUSE_BOUNDS_1DB54)
  ) {
    return false;
  }

  const isLegacyPatched =
    matchesBytes(bytes, 0x1db49, PATCHED_BOUNDS_X_1DB49) &&
    matchesBytes(bytes, 0x1db6a, PATCHED_BOUNDS_Y_1DB6A);
  if (!isLegacyPatched) {
    return false;
  }

  writeBytes(bytes, 0x1db49, ORIG_BOUNDS_X_1DB49);
  writeBytes(bytes, 0x1db6a, ORIG_BOUNDS_Y_1DB6A);
  return true;
}
