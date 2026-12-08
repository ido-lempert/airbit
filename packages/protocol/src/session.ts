import {
  DEFAULT_CHUNK_SIZE,
  DEFAULT_LIMITS,
  EndReason,
  type EndReasonCode,
  FecScheme,
  type FecSchemeCode,
  type ProtocolLimits,
  TransferMode,
  type TransferModeCode,
} from './constants.js';
import {
  type ChunkFrame,
  type EndFrame,
  expectedChunkLength,
  expectedTotalChunks,
  type MetadataFrame,
  validateMetadata,
} from './frames.js';
import { sanitizeMimeType } from './sanitize.js';

/* ----------------------------------------------------------------- shared */

export function randomSessionId(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]!;
}

export async function sha256(data: Blob | Uint8Array): Promise<Uint8Array> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
  return new Uint8Array(await crypto.subtle.digest('SHA-256', buf as BufferSource));
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

/* ----------------------------------------------------------------- sender */

export interface SenderOptions {
  sessionId?: number;
  chunkSize?: number;
  mode?: TransferModeCode;
  profile?: number;
  fec?: FecSchemeCode;
  limits?: ProtocolLimits;
}

/** A file to send. Matches the browser `File` shape; any Blob with a name works. */
export interface NamedBlob extends Blob {
  readonly name: string;
}

/**
 * Builds the metadata frame for a file. Note: WebCrypto has no streaming
 * digest, so this reads the whole file once. Fine under the 16 MiB limit;
 * revisit (incremental SHA-256 in TS/WASM) if the limit grows.
 */
export async function createMetadata(file: NamedBlob, opts: SenderOptions = {}): Promise<MetadataFrame> {
  const chunkSize = opts.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const mode = opts.mode ?? TransferMode.Ofdm;
  const frame: MetadataFrame = {
    type: 'metadata',
    sessionId: opts.sessionId ?? randomSessionId(),
    flags: 0,
    mode,
    profile: opts.profile ?? (mode === TransferMode.Ofdm ? 0x11 : 0), // 32 subcarriers, QPSK (GUESS)
    fec: opts.fec ?? FecScheme.ConvK7R12,
    fileSize: file.size,
    chunkSize,
    totalChunks: expectedTotalChunks(file.size, chunkSize),
    sha256: await sha256(file),
    mimeType: sanitizeMimeType(file.type || 'application/octet-stream'),
    name: file.name,
  };
  const err = validateMetadata(frame, opts.limits ?? DEFAULT_LIMITS);
  if (err) throw new Error(`cannot broadcast this file: ${err}`);
  return frame;
}

/** Reads one chunk from the file on demand, so large files never sit fully in memory. */
export async function readChunk(file: Blob, meta: MetadataFrame, index: number): Promise<ChunkFrame> {
  const start = index * meta.chunkSize;
  const end = start + expectedChunkLength(index, meta.fileSize, meta.chunkSize);
  const payload = new Uint8Array(await file.slice(start, end).arrayBuffer());
  return { type: 'chunk', sessionId: meta.sessionId, index, payload };
}

export function endFrame(meta: MetadataFrame, reason: EndReasonCode = EndReason.Complete): EndFrame {
  return { type: 'end', sessionId: meta.sessionId, totalChunks: meta.totalChunks, reason };
}

export type ScheduleItem = { kind: 'metadata' } | { kind: 'chunk'; index: number } | { kind: 'end' };

export interface ScheduleOptions {
  /** Metadata frames sent before the first chunk. GUESS: 3. */
  leadMetadata?: number;
  /** Re-send metadata after every N chunks so late joiners can sync. GUESS: 16. */
  metadataEvery?: number;
  /** End frames sent after the last chunk. GUESS: 3. */
  trailingEnd?: number;
}

/** The order frames go on air for one broadcast pass. Pure, so the UI can show "chunk i of n". */
export function* broadcastSchedule(totalChunks: number, opts: ScheduleOptions = {}): Generator<ScheduleItem> {
  const lead = opts.leadMetadata ?? 3;
  const every = opts.metadataEvery ?? 16;
  const trail = opts.trailingEnd ?? 3;
  for (let i = 0; i < lead; i++) yield { kind: 'metadata' };
  for (let index = 0; index < totalChunks; index++) {
    if (index > 0 && every > 0 && index % every === 0) yield { kind: 'metadata' };
    yield { kind: 'chunk', index };
  }
  for (let i = 0; i < trail; i++) yield { kind: 'end' };
}

/* --------------------------------------------------------------- receiver */

export type AcceptResult = 'new' | 'duplicate' | 'wrong-session' | 'out-of-range' | 'bad-length';

/**
 * Collects chunks for one session: out-of-order, duplicate-safe, and able
 * to list what is missing. Storage is in memory for v1 (bounded by
 * maxFileSize); swap for OPFS/IndexedDB if the limit grows.
 */
export class ReceiveSession {
  private readonly chunks: (Uint8Array | undefined)[];
  private received = 0;
  private bytes = 0;
  ended: EndReasonCode | null = null;

  constructor(readonly meta: MetadataFrame) {
    this.chunks = new Array(meta.totalChunks);
  }

  accept(frame: ChunkFrame): AcceptResult {
    if (frame.sessionId !== this.meta.sessionId) return 'wrong-session';
    if (frame.index >= this.meta.totalChunks) return 'out-of-range';
    if (frame.payload.length !== expectedChunkLength(frame.index, this.meta.fileSize, this.meta.chunkSize))
      return 'bad-length';
    if (this.chunks[frame.index]) return 'duplicate';
    this.chunks[frame.index] = frame.payload;
    this.received++;
    this.bytes += frame.payload.length;
    return 'new';
  }

  acceptEnd(frame: EndFrame): boolean {
    if (frame.sessionId !== this.meta.sessionId || frame.totalChunks !== this.meta.totalChunks) return false;
    this.ended = frame.reason;
    return true;
  }

  get receivedChunks(): number {
    return this.received;
  }
  get receivedBytes(): number {
    return this.bytes;
  }
  get isComplete(): boolean {
    return this.received === this.meta.totalChunks;
  }

  missing(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.meta.totalChunks; i++) if (!this.chunks[i]) out.push(i);
    return out;
  }

  /** Joins chunks and checks SHA-256. Returns null if incomplete or the hash does not match. */
  async assemble(): Promise<Uint8Array | null> {
    if (!this.isComplete) return null;
    const out = new Uint8Array(this.meta.fileSize);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c!, at);
      at += c!.length;
    }
    return equalBytes(await sha256(out), this.meta.sha256) ? out : null;
  }
}
