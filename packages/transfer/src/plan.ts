import {
  broadcastSchedule,
  CRC_SIZE,
  encodeFrame,
  endFrame,
  EndReason,
  expectedChunkLength,
  HEADER_SIZE,
  type MetadataFrame,
  readChunk,
  type ScheduleItem,
  type ScheduleOptions,
} from '@airbit/protocol';

export interface PlannedFrame {
  item: ScheduleItem;
  /** Frame size in bytes (known up front, without reading the file). */
  bytes: number;
  /** Offset from the start of the broadcast, seconds. */
  start: number;
  /** Airtime, seconds. */
  duration: number;
  /** File payload bytes carried (chunks only). */
  payload: number;
}

export interface PlanProgress {
  /** Index of the frame on air (or items.length when finished). */
  frame: number;
  phase: 'metadata' | 'chunks' | 'done';
  chunksSent: number;
  bytesSent: number;
  /** 0..1 of total airtime. */
  fraction: number;
  remainingSec: number;
}

/**
 * The full on-air schedule of one broadcast pass with timings, computed
 * before anything is played. The UI reads progress from it by elapsed time;
 * the audio adapter asks it for the bytes of each frame just in time, so a
 * large file is never read into memory at once.
 */
export class BroadcastPlan {
  readonly frames: PlannedFrame[] = [];
  readonly totalDuration: number;
  private readonly metadataBytes: Uint8Array;

  constructor(
    readonly meta: MetadataFrame,
    private readonly file: Blob,
    airtime: (frameBytes: number) => number,
    schedule: ScheduleOptions = {},
  ) {
    this.metadataBytes = encodeFrame(meta);
    let t = 0;
    for (const item of broadcastSchedule(meta.totalChunks, schedule)) {
      const payload = item.kind === 'chunk' ? expectedChunkLength(item.index, meta.fileSize, meta.chunkSize) : 0;
      const bytes =
        item.kind === 'metadata'
          ? this.metadataBytes.length
          : item.kind === 'chunk'
            ? HEADER_SIZE + 2 + payload + CRC_SIZE
            : HEADER_SIZE + 3 + CRC_SIZE;
      const duration = airtime(bytes);
      this.frames.push({ item, bytes, start: t, duration, payload });
      t += duration;
    }
    this.totalDuration = t;
  }

  async frameBytes(i: number): Promise<Uint8Array> {
    const f = this.frames[i];
    if (!f) throw new RangeError(`no frame ${i}`);
    switch (f.item.kind) {
      case 'metadata':
        return this.metadataBytes;
      case 'chunk':
        return encodeFrame(await readChunk(this.file, this.meta, f.item.index));
      case 'end':
        return encodeFrame(endFrame(this.meta, EndReason.Complete));
    }
  }

  /** A single END(cancelled) frame, sent when the user stops a broadcast early. */
  cancelFrame(): Uint8Array {
    return encodeFrame(endFrame(this.meta, EndReason.Cancelled));
  }

  /** What has gone out after `elapsed` seconds. A frame counts once it has fully played. */
  progressAt(elapsed: number): PlanProgress {
    let chunksSent = 0;
    let bytesSent = 0;
    let frame = 0;
    let firstChunkSeen = false;
    for (; frame < this.frames.length; frame++) {
      const f = this.frames[frame]!;
      if (f.item.kind === 'chunk') firstChunkSeen = true;
      if (f.start + f.duration > elapsed) break;
      if (f.item.kind === 'chunk') {
        chunksSent++;
        bytesSent += f.payload;
      }
    }
    const done = frame >= this.frames.length;
    return {
      frame,
      phase: done ? 'done' : firstChunkSeen ? 'chunks' : 'metadata',
      chunksSent,
      bytesSent,
      fraction: this.totalDuration > 0 ? Math.min(1, elapsed / this.totalDuration) : 1,
      remainingSec: Math.max(0, this.totalDuration - elapsed),
    };
  }
}
