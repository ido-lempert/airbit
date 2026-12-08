import {
  type ChunkFrame,
  decodeFrame,
  DEFAULT_LIMITS,
  EndReason,
  type MetadataFrame,
  type ProtocolLimits,
  ReceiveSession,
  sanitizeFilename,
  sanitizeMimeType,
  TransferMode,
} from '@airbit/protocol';

/** Receiver states from the spec. UI is driven by these, never by DSP internals. */
export type ReceiverState =
  | 'idle'
  | 'initializing'
  | 'scanning'
  | 'metadata-detected'
  | 'transferring'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** What the radar shows. Derived from ReceiverState plus "a valid frame is arriving right now". */
export type RadarState = 'idle' | 'initializing' | 'scanning' | 'signal' | 'metadata' | 'receiving' | 'completed' | 'failed';

export interface IncomingFile {
  sessionId: number;
  /** Sanitized: safe to display and to offer as a save name. */
  name: string;
  extension: string;
  mimeType: string;
  size: number;
  chunkSize: number;
  totalChunks: number;
  mode: 'robust' | 'ofdm';
}

export interface ReceiverSnapshot {
  state: ReceiverState;
  radar: RadarState;
  /** A frame that passed the header checks is being received right now. */
  signal: { active: boolean; snrDb: number; bytes: number; total: number };
  file: IncomingFile | null;
  receivedChunks: number;
  receivedBytes: number;
  missingChunks: number;
  bytesPerSec: number;
  etaSec: number;
  /** Short human note, e.g. why a transfer is waiting or why it failed. */
  note: string;
  stats: { frames: number; rejected: number; lastSnrDb: number };
}

export type ReceiverInput =
  | { type: 'progress'; bytes: number; total: number; snrDb: number }
  | { type: 'frame'; bytes: Uint8Array; snrDb: number }
  | { type: 'frame-error'; reason: string };

export interface ReceiverMachineOptions {
  limits?: ProtocolLimits;
  /** Clock in seconds. Injectable for tests. */
  now?: () => number;
  /** Estimated airtime of one chunk frame, used for ETA before the rate can be measured. */
  chunkAirtime?: (meta: MetadataFrame) => number;
  /** Which transfer modes this build can actually receive. */
  supportedModes?: ReadonlyArray<number>;
}

const MAX_PENDING_CHUNKS = 64;

/**
 * Framework-free receiver state machine. Feed it link events (from the FSK
 * receiver) with `input`; subscribe to snapshots. Verifies SHA-256 before
 * reporting `completed`; the assembled bytes are then in `result`.
 */
export class ReceiverMachine {
  private snap: ReceiverSnapshot = initialSnapshot();
  private listeners = new Set<(s: ReceiverSnapshot) => void>();
  private session: ReceiveSession | null = null;
  private pending = new Map<number, ChunkFrame[]>(); // chunks heard before their metadata
  private chunkTimes: { t: number; bytes: number }[] = [];
  private readonly limits: ProtocolLimits;
  private readonly now: () => number;
  private readonly supportedModes: ReadonlyArray<number>;
  result: Uint8Array | null = null;

  constructor(private readonly opts: ReceiverMachineOptions = {}) {
    this.limits = opts.limits ?? DEFAULT_LIMITS;
    this.now = opts.now ?? (() => Date.now() / 1000);
    this.supportedModes = opts.supportedModes ?? [TransferMode.Robust];
  }

  get snapshot(): ReceiverSnapshot {
    return this.snap;
  }

  subscribe(fn: (s: ReceiverSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.snap);
    return () => this.listeners.delete(fn);
  }

  /* --------------------------------------------------------- lifecycle */

  initializing(): void {
    this.clear();
    this.set({ state: 'initializing', note: 'Starting microphone…' });
  }

  scanning(): void {
    this.set({ state: 'scanning', note: '' });
  }

  /** Back to scanning for a new file (after completed / failed). */
  listenAgain(): void {
    this.clear();
    this.set({ state: 'scanning' });
  }

  fail(note: string): void {
    this.set({ state: 'failed', note, signal: { ...this.snap.signal, active: false } });
  }

  cancel(): void {
    this.set({ state: 'cancelled', note: 'Stopped.', signal: { ...this.snap.signal, active: false } });
  }

  stop(): void {
    this.clear();
    this.set({ state: 'idle', note: '' });
  }

  /* ------------------------------------------------------------- input */

  input(e: ReceiverInput): void {
    if (!this.listening) return;
    switch (e.type) {
      case 'progress':
        this.set({ signal: { active: true, snrDb: e.snrDb, bytes: e.bytes, total: e.total } });
        return;
      case 'frame-error':
        this.set({
          signal: { ...this.snap.signal, active: false },
          stats: { ...this.snap.stats, rejected: this.snap.stats.rejected + 1 },
        });
        return;
      case 'frame':
        this.onFrame(e.bytes, e.snrDb);
        return;
    }
  }

  private get listening(): boolean {
    const s = this.snap.state;
    return s === 'scanning' || s === 'metadata-detected' || s === 'transferring';
  }

  private onFrame(bytes: Uint8Array, snrDb: number): void {
    const signal = { ...this.snap.signal, active: false };
    const r = decodeFrame(bytes, this.limits);
    if (!r.ok) {
      this.set({ signal, stats: { ...this.snap.stats, rejected: this.snap.stats.rejected + 1 } });
      return;
    }
    const stats = { ...this.snap.stats, frames: this.snap.stats.frames + 1, lastSnrDb: snrDb };
    this.set({ signal, stats });
    const f = r.frame;

    if (f.type === 'metadata') return this.onMetadata(f);

    const s = this.session;
    if (f.type === 'chunk') {
      if (!s) return this.holdChunk(f);
      if (f.sessionId !== s.meta.sessionId) return;
      if (s.accept(f) === 'new') this.onNewChunk(f.payload.length);
      return;
    }

    // END
    if (!s || f.sessionId !== s.meta.sessionId || !s.acceptEnd(f)) return;
    if (s.isComplete) return;
    const missing = s.missing().length;
    this.set({
      missingChunks: missing,
      note:
        f.reason === EndReason.Cancelled
          ? 'The sender stopped the broadcast. Keep listening if they start it again.'
          : `Broadcast ended with ${missing} of ${s.meta.totalChunks} chunks missed. Keep listening: if the sender broadcasts again, the gaps fill in.`,
    });
  }

  private onMetadata(m: MetadataFrame): void {
    const s = this.session;
    if (s && s.meta.sessionId === m.sessionId) return; // repeat of what we have
    // Switch to another broadcast only if nothing of the current one has arrived.
    if (s && s.receivedChunks > 0) return;

    const file = describe(m, this.limits);
    if (!this.supportedModes.includes(m.mode)) {
      this.session = null;
      this.set({
        state: 'failed',
        file,
        note: 'This broadcast uses the high-speed OFDM mode, which this version cannot receive yet.',
      });
      return;
    }
    this.session = new ReceiveSession(m);
    this.chunkTimes = [];
    this.set({
      state: 'metadata-detected',
      file,
      receivedChunks: 0,
      receivedBytes: 0,
      missingChunks: m.totalChunks,
      bytesPerSec: 0,
      etaSec: this.opts.chunkAirtime ? this.opts.chunkAirtime(m) * m.totalChunks : NaN,
      note: '',
    });
    const held = this.pending.get(m.sessionId) ?? [];
    this.pending.clear();
    for (const c of held) if (this.session.accept(c) === 'new') this.onNewChunk(c.payload.length);
  }

  private holdChunk(c: ChunkFrame): void {
    const list = this.pending.get(c.sessionId) ?? [];
    if (list.length < MAX_PENDING_CHUNKS) list.push(c);
    this.pending.set(c.sessionId, list);
    if (this.pending.size > 4) this.pending.delete(this.pending.keys().next().value!);
  }

  private onNewChunk(bytes: number): void {
    const s = this.session!;
    const t = this.now();
    this.chunkTimes.push({ t, bytes });
    if (this.chunkTimes.length > 32) this.chunkTimes.shift();
    const rate = measureRate(this.chunkTimes);
    const remaining = s.meta.fileSize - s.receivedBytes;
    let eta = rate > 0 ? remaining / rate : NaN;
    if (!Number.isFinite(eta) && this.opts.chunkAirtime)
      eta = this.opts.chunkAirtime(s.meta) * (s.meta.totalChunks - s.receivedChunks);

    this.set({
      state: s.isComplete ? 'verifying' : 'transferring',
      receivedChunks: s.receivedChunks,
      receivedBytes: s.receivedBytes,
      missingChunks: s.meta.totalChunks - s.receivedChunks,
      bytesPerSec: rate,
      etaSec: s.isComplete ? 0 : eta,
      note: s.isComplete ? 'Verifying SHA-256…' : this.snap.state === 'transferring' ? this.snap.note : '',
    });
    if (s.isComplete) void this.verify(s);
  }

  private async verify(s: ReceiveSession): Promise<void> {
    const data = await s.assemble();
    if (this.session !== s || this.snap.state !== 'verifying') return;
    if (data) {
      this.result = data;
      this.set({ state: 'completed', note: 'SHA-256 verified.' });
    } else {
      this.set({ state: 'failed', note: 'Integrity check failed: the file does not match its SHA-256.' });
    }
  }

  /* ------------------------------------------------------------ helpers */

  private clear(): void {
    this.session = null;
    this.pending.clear();
    this.chunkTimes = [];
    this.result = null;
    this.snap = { ...initialSnapshot(), stats: this.snap.stats };
  }

  private set(patch: Partial<ReceiverSnapshot>): void {
    const next = { ...this.snap, ...patch };
    next.radar = radarFor(next);
    this.snap = next;
    for (const fn of this.listeners) fn(next);
  }
}

function initialSnapshot(): ReceiverSnapshot {
  return {
    state: 'idle',
    radar: 'idle',
    signal: { active: false, snrDb: 0, bytes: 0, total: 0 },
    file: null,
    receivedChunks: 0,
    receivedBytes: 0,
    missingChunks: 0,
    bytesPerSec: 0,
    etaSec: NaN,
    note: '',
    stats: { frames: 0, rejected: 0, lastSnrDb: 0 },
  };
}

export function radarFor(s: Pick<ReceiverSnapshot, 'state' | 'signal'>): RadarState {
  switch (s.state) {
    case 'idle':
    case 'cancelled':
      return 'idle';
    case 'initializing':
      return 'initializing';
    case 'scanning':
      return s.signal.active ? 'signal' : 'scanning';
    case 'metadata-detected':
      return 'metadata';
    case 'transferring':
    case 'verifying':
      return 'receiving';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
  }
}

function describe(m: MetadataFrame, limits: ProtocolLimits): IncomingFile {
  const name = sanitizeFilename(m.name, limits.maxNameBytes);
  const dot = name.lastIndexOf('.');
  return {
    sessionId: m.sessionId,
    name,
    extension: dot > 0 ? name.slice(dot + 1).toLowerCase() : '',
    mimeType: sanitizeMimeType(m.mimeType),
    size: m.fileSize,
    chunkSize: m.chunkSize,
    totalChunks: m.totalChunks,
    mode: m.mode === TransferMode.Ofdm ? 'ofdm' : 'robust',
  };
}

/** Bytes/s over the recent window: bytes after the first sample divided by the time span. */
function measureRate(samples: { t: number; bytes: number }[]): number {
  if (samples.length < 2) return 0;
  const span = samples[samples.length - 1]!.t - samples[0]!.t;
  if (span <= 0) return 0;
  let bytes = 0;
  for (let i = 1; i < samples.length; i++) bytes += samples[i]!.bytes;
  return bytes / span;
}
