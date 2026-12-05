export function matchesBytes(
  buf: Uint8Array,
  offset: number,
  expected: number[],
): boolean {
  if (offset < 0 || offset + expected.length > buf.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (buf[offset + i] !== expected[i]) return false;
  }
  return true;
}

export function writeBytes(
  buf: Uint8Array,
  offset: number,
  patch: number[],
): void {
  for (let i = 0; i < patch.length; i++) {
    buf[offset + i] = patch[i];
  }
}
