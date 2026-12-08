import { describe, expect, it } from 'vitest';
import {
  decodeFrame,
  encodeFrame,
  EndReason,
  FecScheme,
  FRAME_OVERHEAD,
  type MetadataFrame,
  TransferMode,
  FrameEncodeError,
} from '../src/index.js';
import { DEFAULT_LIMITS, type ProtocolLimits } from '../src/constants.js';
import { crc32 } from '../src/crc32.js';

const meta = (over: Partial<MetadataFrame> = {}): MetadataFrame => ({
  type: 'metadata',
  sessionId: 0xa83f9101,
  flags: 0,
  mode: TransferMode.Ofdm,
  profile: 0x11,
  fec: FecScheme.ConvK7R12,
  fileSize: 1048576,
  chunkSize: 1024,
  totalChunks: 1024,
  sha256: new Uint8Array(32).fill(7),
  mimeType: 'application/zip',
  name: 'presentation.zip',
  ...over,
});

/** Recomputes the CRC so tests can tamper with fields and still reach semantic checks. */
function reCrc(frame: Uint8Array): Uint8Array {
  const n = frame.length - 4;
  new DataView(frame.buffer).setUint32(n, crc32(frame, 0, n), false);
  return frame;
}

describe('frame layout', () => {
  it('encodes the documented metadata example to the exact expected bytes', () => {
    const bytes = encodeFrame(meta());
    // header 8 + fixed 44 + 1+15 mime + 1+16 name + crc 4
    expect(bytes.length).toBe(8 + 44 + 16 + 17 + 4);
    expect(Array.from(bytes.slice(0, 8))).toEqual([0xab, 0x11, 0xa8, 0x3f, 0x91, 0x01, 0x00, 77]);
    // flags, mode, profile, fec
    expect(Array.from(bytes.slice(8, 12))).toEqual([0x00, 0x01, 0x11, 0x01]);
    // fileSize 1048576 big-endian, chunkSize 1024, totalChunks 1024
    expect(Array.from(bytes.slice(12, 20))).toEqual([0x00, 0x10, 0x00, 0x00, 0x04, 0x00, 0x04, 0x00]);
  });

  it('chunk overhead is 14 bytes', () => {
    const bytes = encodeFrame({ type: 'chunk', sessionId: 1, index: 5, payload: new Uint8Array(1024) });
    expect(bytes.length).toBe(1024 + FRAME_OVERHEAD + 2);
    expect(bytes[1]).toBe(0x12);
  });
});

describe('round trip', () => {
  it('metadata', () => {
    const m = meta({ name: 'résumé – final 📄.pdf', mimeType: 'application/pdf' });
    const r = decodeFrame(encodeFrame(m));
    expect(r).toEqual({ ok: true, frame: m });
  });
  it('robust-mode metadata with empty MIME and empty file', () => {
    const m = meta({ mode: TransferMode.Robust, profile: 0, fileSize: 0, totalChunks: 0, mimeType: '' });
    expect(decodeFrame(encodeFrame(m))).toEqual({ ok: true, frame: m });
  });
  it('chunk', () => {
    const payload = crypto.getRandomValues(new Uint8Array(1000));
    const f = { type: 'chunk' as const, sessionId: 42, index: 65535, payload };
    expect(decodeFrame(encodeFrame(f))).toEqual({ ok: true, frame: f });
  });
  it('end', () => {
    const f = { type: 'end' as const, sessionId: 42, totalChunks: 10, reason: EndReason.Cancelled };
    expect(decodeFrame(encodeFrame(f))).toEqual({ ok: true, frame: f });
  });
});

describe('decoder rejects bad input without throwing', () => {
  const good = () => encodeFrame(meta());

  it('too short', () => expect(decodeFrame(new Uint8Array(5))).toMatchObject({ ok: false, error: 'too-short' }));
  it('bad magic', () => {
    const b = good();
    b[0] = 0x00;
    expect(decodeFrame(b)).toMatchObject({ ok: false, error: 'bad-magic' });
  });
  it('truncated frame', () => {
    expect(decodeFrame(good().slice(0, -1))).toMatchObject({ ok: false, error: 'length-mismatch' });
  });
  it('every single-bit flip is caught', () => {
    const base = good();
    for (let byte = 1; byte < base.length; byte++) {
      for (let bit = 0; bit < 8; bit++) {
        const b = base.slice();
        b[byte]! ^= 1 << bit;
        const r = decodeFrame(b);
        expect(r.ok).toBe(false);
      }
    }
  });
  it('unsupported version', () => {
    const b = good();
    b[1] = 0x21;
    expect(decodeFrame(reCrc(b))).toMatchObject({ ok: false, error: 'unsupported-version' });
  });
  it('unknown type', () => {
    const b = good();
    b[1] = 0x1f;
    expect(decodeFrame(reCrc(b))).toMatchObject({ ok: false, error: 'unknown-type' });
  });
  it('file over the size limit is rejected before allocation', () => {
    const b = encodeFrame(meta());
    expect(decodeFrame(b)).toMatchObject({ ok: true });
    const big = encodeFrame(meta({ fileSize: 32 * 1024 * 1024, chunkSize: 4096, totalChunks: 8192 }), defaultLimitsWith({ maxFileSize: 2 ** 32 - 1 }));
    expect(decodeFrame(big)).toMatchObject({ ok: false, error: 'invalid-metadata' });
  });
  it('totalChunks that does not match size/chunkSize', () => {
    const b = good();
    b[19] = 0x01; // totalChunks 1024 -> 1025
    expect(decodeFrame(reCrc(b))).toMatchObject({ ok: false, error: 'invalid-metadata' });
  });
  it('invalid UTF-8 filename', () => {
    const b = good();
    b[b.length - 5] = 0xff; // last byte of name
    expect(decodeFrame(reCrc(b))).toMatchObject({ ok: false, error: 'invalid-metadata' });
  });
  it('encrypted flag is refused by v1', () => {
    const b = good();
    b[8] = 0x01;
    expect(decodeFrame(reCrc(b))).toMatchObject({ ok: false, error: 'invalid-metadata' });
  });
  it('random garbage never throws', () => {
    for (let i = 0; i < 2000; i++) {
      const b = crypto.getRandomValues(new Uint8Array(1 + (i % 200)));
      if (i % 2) b[0] = 0xab;
      expect(() => decodeFrame(b)).not.toThrow();
    }
  });
});

describe('encoder refuses invalid frames', () => {
  it('name too long', () => {
    expect(() => encodeFrame(meta({ name: 'a'.repeat(129) }))).toThrow(FrameEncodeError);
  });
  it('empty name', () => {
    expect(() => encodeFrame(meta({ name: '' }))).toThrow(FrameEncodeError);
  });
  it('empty chunk payload', () => {
    expect(() => encodeFrame({ type: 'chunk', sessionId: 1, index: 0, payload: new Uint8Array() })).toThrow(FrameEncodeError);
  });
  it('chunk index over u16', () => {
    expect(() => encodeFrame({ type: 'chunk', sessionId: 1, index: 65536, payload: new Uint8Array(1) })).toThrow(FrameEncodeError);
  });
});

function defaultLimitsWith(over: Partial<ProtocolLimits>): ProtocolLimits {
  return { ...DEFAULT_LIMITS, ...over };
}

describe('frameLengthFromPrefix', () => {
  it('reports the length after the header and rejects garbage early', async () => {
    const { frameLengthFromPrefix, encodeFrame } = await import('../src/index.js');
    const f = encodeFrame({ type: 'end', sessionId: 7, totalChunks: 3, reason: 0 });
    expect(frameLengthFromPrefix(f.subarray(0, 1))).toBe(0);
    expect(frameLengthFromPrefix(f.subarray(0, 7))).toBe(0);
    expect(frameLengthFromPrefix(f.subarray(0, 8))).toBe(f.length);
    expect(frameLengthFromPrefix(Uint8Array.of(0x12))).toBe(-1);
    expect(frameLengthFromPrefix(Uint8Array.of(0xab, 0x29))).toBe(-1); // v2
    expect(frameLengthFromPrefix(Uint8Array.of(0xab, 0x1f))).toBe(-1); // unknown type
    expect(frameLengthFromPrefix(f.subarray(0, 8), 10)).toBe(-1); // over the link limit
  });
});
