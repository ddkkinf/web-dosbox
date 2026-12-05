import { matchesBytes } from "./binary-utils";

const SIG_SET_MOUSE_POS_1D9D9 = [
  0x55, 0x8b, 0xec, 0x83, 0xec, 0x20, 0x1e, 0xb8, 0xdc, 0x3c, 0x8e, 0xd8,
  0xc7, 0x46, 0xf0, 0x04, 0x00, // mov word [bp-10h], 4 (INT 33h AX=04h)
  0x8b, 0x46, 0x06, 0x89, 0x46, 0xf4, // regs.cx = x
  0x8b, 0x46, 0x08, 0x05, 0x28, 0x00, 0x89, 0x46, 0xf6, // regs.dx = y + 40
];

/**
 * Fix 3: Disable SetMousePos (18c7:0169, file offset 0x1d9d9), which is called solely by MenuFunc
 * to warp the DOS cursor into a newly opened menu and back on close.
 * In browser absolute mouse mode, the OS cursor cannot be warped, so warping only causes cursor jumps.
 */
export function applyFixMenuCursorWarp(bytes: Uint8Array): boolean {
  if (!matchesBytes(bytes, 0x1d9d9, SIG_SET_MOUSE_POS_1D9D9)) {
    return false;
  }

  bytes[0x1d9d9] = 0xcb; // retf (cdecl caller cleans up stack)
  return true;
}
