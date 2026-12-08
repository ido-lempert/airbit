import { ByteReader, ByteWriter, WireError } from './bytes.js';
import {
  CRC_SIZE,
  DEFAULT_LIMITS,
  EndReason,
  type EndReasonCode,
  FecScheme,
  type FecSchemeCode,
  FRAME_OVERHEAD,
  FrameType,
  HEADER_SIZE,
  KNOWN_METADATA_FLAGS,
  MAGIC,
  PROTOCOL_VERSION,
  type ProtocolLimits,
  SHA256_SIZE,
  TransferMode,
  type TransferModeCode,
} from './constants.js';
import { crc32 } from './crc32.js';

/* ------------------------------------------------------------------ types */

export interface MetadataFrame {
  type: 'metadata';
  sessionId: number;
  flags: number;
  mode: TransferModeCode;
  /** OFDM profile byte (subcarriers << 4 | modulation). Ignored when mode is Robust. */
  profile: number;
  fec: FecSchemeCode;
  fileSize: number;
  chunkSize: number;
  totalChunks: number;
  sha256: Uint8Array;
  mimeType: string;
  /** Raw, untrusted filename. Run it through `sanitizeFilename` before use. */
  name: string;
}

export interface ChunkFrame {
  type: 'chunk';
  sessionId: number;
  index: number;
  payload: Uint8Array;
}

export interface EndFrame {
  type: 'end';
  sessionId: number;
  totalChunks: number;
  reason: EndReasonCode;
}

export type Frame = MetadataFrame | ChunkFrame | EndFrame;

export type DecodeErrorCode =
  | 'too-short'
  | 'bad-magic'
  | 'length-mismatch'
  | 'bad-crc'
  | 'unsupported-version'
  | 'unknown-type'
  | 'invalid-metadata'
  | 'invalid-chunk'
  | 'invalid-end';

export type DecodeResult =
  | { ok: true; frame: Frame }
  | { ok: false; error: DecodeErrorCode; message: string };

/* ---------------------------------------------------------------- helpers */

const utf8 = new TextEncoder();
const utf8Strict = new TextDecoder('utf-8', { fatal: true });

const KNOWN_MODES = new Set<number>(Object.values(TransferMode));
const KNOWN_FEC = new Set<number>(Object.values(FecScheme));
const KNOWN_END_REASONS = new Set<number>(Object.values(EndReason));
const SUBCARRIER_CODES = new Set([0x0, 0x1, 0x2]);
const MODULATION_CODES = new Set([0x0, 0x1, 0x2]);
const MIME_ASCII = /^[\x21-\x7e]*$/;

export class FrameEncodeError extends Error {}

function isU16(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= 0xffff;
}
function isU32(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
}

export function expectedTotalChunks(fileSize: number, chunkSize: number): number {
  return Math.ceil(fileSize / chunkSize);
}

/** Byte length of chunk `index` for a file of `fileSize` split into `chunkSize` pieces. */
export function expectedChunkLength(index: number, fileSize: number, chunkSize: number): number {
  const total = expectedTotalChunks(fileSize, chunkSize);
  if (index < 0 || index >= total) return 0;
  return index === total - 1 ? fileSize - chunkSize * (total - 1) : chunkSize;
}

/**
 * Checks metadata semantics. Used by both the encoder (to refuse building
 * a bad frame) and the decoder (to refuse a bad frame before any storage
 * is allocated). Returns an error message or null.
 */
export function validateMetadata(
  m: Omit<MetadataFrame, 'type'>,
  limits: ProtocolLimits = DEFAULT_LIMITS,
): string | null {
  if (!isU32(m.sessionId)) return 'sessionId must be u32';
  if ((m.flags & ~KNOWN_METADATA_FLAGS) !== 0) return `unsupported flags 0x${m.flags.toString(16)}`;
  if (!KNOWN_MODES.has(m.mode)) return `unknown transfer mode ${m.mode}`;
  if (m.mode === TransferMode.Ofdm) {
    if (!SUBCARRIER_CODES.has(m.profile >> 4) || !MODULATION_CODES.has(m.profile & 0xf))
      return `unknown OFDM profile 0x${m.profile.toString(16)}`;
  } else if (m.profile !== 0) return 'profile must be 0 in robust mode';
  if (!KNOWN_FEC.has(m.fec)) return `unknown FEC scheme ${m.fec}`;
  if (!isU32(m.fileSize)) return 'fileSize must be u32';
  if (m.fileSize > limits.maxFileSize) return `file too large (${m.fileSize} > ${limits.maxFileSize})`;
  if (!Number.isInteger(m.chunkSize) || m.chunkSize < limits.minChunkSize || m.chunkSize > limits.maxChunkSize)
    return `chunkSize ${m.chunkSize} outside ${limits.minChunkSize}..${limits.maxChunkSize}`;
  if (m.totalChunks !== expectedTotalChunks(m.fileSize, m.chunkSize))
    return `totalChunks ${m.totalChunks} does not match fileSize/chunkSize`;
  if (m.totalChunks > limits.maxTotalChunks) return `too many chunks (${m.totalChunks})`;
  if (m.sha256.length !== SHA256_SIZE) return 'sha256 must be 32 bytes';
  const nameBytes = utf8.encode(m.name).length;
  if (nameBytes < 1 || nameBytes > limits.maxNameBytes) return `name must be 1..${limits.maxNameBytes} UTF-8 bytes`;
  if (m.mimeType.length > limits.maxMimeBytes || !MIME_ASCII.test(m.mimeType))
    return `mimeType must be printable ASCII, max ${limits.maxMimeBytes} bytes`;
  return null;
}

/* ---------------------------------------------------------------- encoder */

function bodyOf(frame: Frame, limits: ProtocolLimits): Uint8Array {
  switch (frame.type) {
    case 'metadata': {
      const err = validateMetadata(frame, limits);
      if (err) throw new FrameEncodeError(err);
      const name = utf8.encode(frame.name);
      const mime = utf8.encode(frame.mimeType);
      const body = new Uint8Array(44 + 1 + mime.length + 1 + name.length);
      new ByteWriter(body)
        .u8(frame.flags)
        .u8(frame.mode)
        .u8(frame.profile)
        .u8(frame.fec)
        .u32(frame.fileSize)
        .u16(frame.chunkSize)
        .u16(frame.totalChunks)
        .raw(frame.sha256)
        .u8(mime.length)
        .raw(mime)
        .u8(name.length)
        .raw(name);
      return body;
    }
    case 'chunk': {
      if (!isU16(frame.index)) throw new FrameEncodeError('chunk index must be u16');
      if (frame.payload.length < 1 || frame.payload.length > limits.maxChunkSize)
        throw new FrameEncodeError(`chunk payload must be 1..${limits.maxChunkSize} bytes`);
      const body = new Uint8Array(2 + frame.payload.length);
      new ByteWriter(body).u16(frame.index).raw(frame.payload);
      return body;
    }
    case 'end': {
      if (!isU16(frame.totalChunks)) throw new FrameEncodeError('totalChunks must be u16');
      if (!KNOWN_END_REASONS.has(frame.reason)) throw new FrameEncodeError(`unknown end reason ${frame.reason}`);
      const body = new Uint8Array(3);
      new ByteWriter(body).u16(frame.totalChunks).u8(frame.reason);
      return body;
    }
  }
}

const TYPE_CODE = { metadata: FrameType.Metadata, chunk: FrameType.Chunk, end: FrameType.End } as const;

/** Serializes a frame to bytes: header + body + CRC-32. FEC/interleaving are applied below this layer. */
export function encodeFrame(frame: Frame, limits: ProtocolLimits = DEFAULT_LIMITS): Uint8Array {
  if (!isU32(frame.sessionId)) throw new FrameEncodeError('sessionId must be u32');
  const body = bodyOf(frame, limits);
  const out = new Uint8Array(HEADER_SIZE + body.length + CRC_SIZE);
  const w = new ByteWriter(out)
    .u8(MAGIC)
    .u8((PROTOCOL_VERSION << 4) | TYPE_CODE[frame.type])
    .u32(frame.sessionId)
    .u16(body.length)
    .raw(body);
  w.u32(crc32(out, 0, HEADER_SIZE + body.length));
  return out;
}

/* ---------------------------------------------------------------- decoder */

function fail(error: DecodeErrorCode, message: string): DecodeResult {
  return { ok: false, error, message };
}

/**
 * Parses one frame. Never throws on hostile input: returns `{ ok: false }`
 * with a reason instead. Check order is magic, length, CRC, version, type,
 * body, so only CRC-valid frames ever reach semantic validation.
 */
export function decodeFrame(bytes: Uint8Array, limits: ProtocolLimits = DEFAULT_LIMITS): DecodeResult {
  if (bytes.length < FRAME_OVERHEAD) return fail('too-short', `${bytes.length} bytes`);
  if (bytes[0] !== MAGIC) return fail('bad-magic', `0x${bytes[0]!.toString(16)}`);

  const r = new ByteReader(bytes);
  r.u8();
  const vt = r.u8();
  const sessionId = r.u32();
  const bodyLength = r.u16();
  if (HEADER_SIZE + bodyLength + CRC_SIZE !== bytes.length)
    return fail('length-mismatch', `header says body ${bodyLength}, frame is ${bytes.length}`);

  const crcAt = HEADER_SIZE + bodyLength;
  const wireCrc = new DataView(bytes.buffer, bytes.byteOffset + crcAt, 4).getUint32(0, false);
  if (crc32(bytes, 0, crcAt) !== wireCrc) return fail('bad-crc', 'CRC-32 mismatch');

  const version = vt >> 4;
  if (version !== PROTOCOL_VERSION) return fail('unsupported-version', `v${version}`);

  const body = new ByteReader(bytes, HEADER_SIZE, crcAt);
  const type = vt & 0xf;
  try {
    switch (type) {
      case FrameType.Metadata:
        return decodeMetadata(sessionId, body, limits);
      case FrameType.Chunk:
        return decodeChunk(sessionId, body, limits);
      case FrameType.End:
        return decodeEnd(sessionId, body);
      default:
        return fail('unknown-type', `0x${type.toString(16)}`);
    }
  } catch (e) {
    if (e instanceof WireError) {
      const code = type === FrameType.Metadata ? 'invalid-metadata' : type === FrameType.Chunk ? 'invalid-chunk' : 'invalid-end';
      return fail(code, e.message);
    }
    throw e;
  }
}

function decodeMetadata(sessionId: number, r: ByteReader, limits: ProtocolLimits): DecodeResult {
  const flags = r.u8();
  const mode = r.u8() as TransferModeCode;
  const profile = r.u8();
  const fec = r.u8() as FecSchemeCode;
  const fileSize = r.u32();
  const chunkSize = r.u16();
  const totalChunks = r.u16();
  const sha256 = r.raw(SHA256_SIZE);
  const mimeLen = r.u8();
  const mimeBytes = r.raw(mimeLen);
  const nameLen = r.u8();
  const nameBytes = r.raw(nameLen);
  if (r.remaining !== 0) return fail('invalid-metadata', `${r.remaining} trailing bytes`);

  let name: string;
  let mimeType: string;
  try {
    name = utf8Strict.decode(nameBytes);
    mimeType = utf8Strict.decode(mimeBytes);
  } catch {
    return fail('invalid-metadata', 'name or mimeType is not valid UTF-8');
  }
  const frame: MetadataFrame = {
    type: 'metadata', sessionId, flags, mode, profile, fec,
    fileSize, chunkSize, totalChunks, sha256, mimeType, name,
  };
  const err = validateMetadata(frame, limits);
  return err ? fail('invalid-metadata', err) : { ok: true, frame };
}

function decodeChunk(sessionId: number, r: ByteReader, limits: ProtocolLimits): DecodeResult {
  const index = r.u16();
  const len = r.remaining;
  if (len < 1 || len > limits.maxChunkSize) return fail('invalid-chunk', `payload length ${len}`);
  return { ok: true, frame: { type: 'chunk', sessionId, index, payload: r.raw(len) } };
}

function decodeEnd(sessionId: number, r: ByteReader): DecodeResult {
  const totalChunks = r.u16();
  const reason = r.u8() as EndReasonCode;
  if (r.remaining !== 0) return fail('invalid-end', `${r.remaining} trailing bytes`);
  if (!KNOWN_END_REASONS.has(reason)) return fail('invalid-end', `unknown reason ${reason}`);
  return { ok: true, frame: { type: 'end', sessionId, totalChunks, reason } };
}
