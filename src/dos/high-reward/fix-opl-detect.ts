import { matchesBytes, writeBytes } from "./binary-utils";

/**
 * CTMIDI v1.02 (loaded from ATTK.MID by both OP.EXE and MAIN.EXE) OPL status wait loop at 0x1516:
 *   push cx
 *   push dx
 *   mov  cx, 0x0100       ; <--- ONLY 256 iterations (~1,280 CPU cycles)!
 *   mov  ah, al
 *   and  ah, 0xe0
 *   mov  dx, [0x1e6b]     ; SB16 OPL status port (0x220)
 * wait_loop:
 *   in   al, dx
 *   and  al, 0xe0
 *   cmp  al, ah
 *   jz   ok
 *   loop wait_loop
 *   stc                   ; timeout -> OPL detection fails -> game runs completely silent!
 *
 * OPL Timer 1 takes 80 microseconds to expire. Under DOSBox `cycles=max` on modern CPUs,
 * 256 iterations can finish in <80 microseconds (especially when MAIN.EXE boots right after
 * OP.EXE has warmed up the dynamic cycles governor), causing intermittent silence on the main screen.
 * Raising the retry limit from 0x0100 (256) to 0xffff (65,535) eliminates the race with zero delay.
 */
const SIG_CTMIDI_OPL_WAIT_1516 = [
  0x51, 0x52,
  0xb9, 0x00, 0x01, // mov cx, 0x0100
  0x8a, 0xe0, 0x80, 0xe4, 0xe0,
  0x8b, 0x16, 0x6b, 0x1e,
  0xec, 0x24, 0xe0, 0x38, 0xc4,
  0x74, 0x05, 0xe2, 0xf7, 0xf9,
];

export function applyFixOplDetectTimeout(bytes: Uint8Array): boolean {
  if (!matchesBytes(bytes, 0x1516, SIG_CTMIDI_OPL_WAIT_1516)) {
    return false;
  }

  writeBytes(bytes, 0x1518, [0xb9, 0xff, 0xff]); // mov cx, 0xffff
  return true;
}
