import { CRC_SIZE, FrameType, HEADER_SIZE, MAGIC, PROTOCOL_VERSION } from './constants.js';

/*
 * Link-layer helpers. Kept free of TextEncoder/WebCrypto (and of anything
 * with module-level side effects) so they can run inside an AudioWorklet,
 * whose global scope has neither.
 */

const KNOWN_TYPES = new Set<number>(Object.values(FrameType));

/**
 * For a byte-at-a-time link (the robust FSK mode): given the first bytes of
 * a frame, returns its total length, 0 if more bytes are needed, or -1 as
 * soon as the bytes cannot start a valid v1 frame. Checking magic, version
 * and type early lets the receiver reject noise after 1-2 bytes instead of
 * reading a whole bogus frame.
 */
export function frameLengthFromPrefix(prefix: Uint8Array, maxFrameBytes = 0xffff): number {
  if (prefix.length < 1) return 0;
  if (prefix[0] !== MAGIC) return -1;
  if (prefix.length < 2) return 0;
  const vt = prefix[1]!;
  if (vt >> 4 !== PROTOCOL_VERSION || !KNOWN_TYPES.has(vt & 0xf)) return -1;
  if (prefix.length < HEADER_SIZE) return 0;
  const total = HEADER_SIZE + ((prefix[6]! << 8) | prefix[7]!) + CRC_SIZE;
  return total <= maxFrameBytes ? total : -1;
}
