import { crc16 } from './crc16';

/**
 * Phase 1 frame (after the acoustic preamble):
 *
 *   [ length (1 byte) | payload (length bytes) | CRC-16 over length+payload (2 bytes, big-endian) ]
 *
 * Phase 2 replaces this with the versioned binary session/metadata protocol.
 */
export function encodeFrame(payload: Uint8Array, maxPayload: number): Uint8Array {
  if (payload.length === 0 || payload.length > maxPayload) {
    throw new RangeError(`payload must be 1..${maxPayload} bytes, got ${payload.length}`);
  }
  const frame = new Uint8Array(payload.length + 3);
  frame[0] = payload.length;
  frame.set(payload, 1);
  const crc = crc16(frame.subarray(0, payload.length + 1));
  frame[payload.length + 1] = crc >> 8;
  frame[payload.length + 2] = crc & 0xff;
  return frame;
}

/** Total frame bytes implied by a length byte, or null if the length is invalid. */
export function frameLengthFromHeader(lengthByte: number, maxPayload: number): number | null {
  return lengthByte >= 1 && lengthByte <= maxPayload ? lengthByte + 3 : null;
}

/** Returns the payload if the CRC matches, otherwise null. */
export function decodeFrame(frame: Uint8Array): Uint8Array | null {
  const len = frame[0];
  if (frame.length !== len + 3) return null;
  const expected = (frame[len + 1] << 8) | frame[len + 2];
  return crc16(frame.subarray(0, len + 1)) === expected ? frame.slice(1, len + 1) : null;
}

/** Bytes -> symbols, MSB first. */
export function bytesToSymbols(bytes: Uint8Array, bitsPerSymbol: number): number[] {
  const out: number[] = [];
  const perByte = 8 / bitsPerSymbol;
  const mask = (1 << bitsPerSymbol) - 1;
  for (const byte of bytes) {
    for (let i = perByte - 1; i >= 0; i--) out.push((byte >> (i * bitsPerSymbol)) & mask);
  }
  return out;
}

/** Symbols -> bytes, MSB first. Length must be a multiple of symbols-per-byte. */
export function symbolsToBytes(symbols: readonly number[], bitsPerSymbol: number): Uint8Array {
  const perByte = 8 / bitsPerSymbol;
  const out = new Uint8Array(Math.floor(symbols.length / perByte));
  for (let i = 0; i < out.length; i++) {
    let v = 0;
    for (let j = 0; j < perByte; j++) v = (v << bitsPerSymbol) | symbols[i * perByte + j];
    out[i] = v;
  }
  return out;
}
