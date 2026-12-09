import { Injectable, signal } from '@angular/core';
import { createMetadata, TransferMode, type MetadataFrame } from '@airbit/protocol';
import {
  BroadcastPlan,
  ROBUST_CHUNK_SIZE,
  ROBUST_MAX_FILE,
  ROBUST_SCHEDULE,
  robustAirtime,
  SenderMachine,
  type SenderSnapshot,
} from '@airbit/transfer';
import { keepAwake, Transmitter } from '../audio/web-audio';

export interface OutgoingFile {
  name: string;
  mimeType: string;
  size: number;
  totalChunks: number;
  duration: number;
  sessionId: number;
}

/** Angular face of the framework-free SenderMachine + the speaker transmitter. */
@Injectable({ providedIn: 'root' })
export class SenderService {
  private readonly machine = new SenderMachine();
  private tx: Transmitter | null = null;
  private plan: BroadcastPlan | null = null;
  private file: File | null = null;
  private meta: MetadataFrame | null = null;
  private release: (() => void) | null = null;

  readonly snapshot = signal<SenderSnapshot>(this.machine.snapshot);
  readonly outgoing = signal<OutgoingFile | null>(null);

  constructor() {
    this.machine.subscribe((s) => this.snapshot.set(s));
  }

  get analyser(): AnalyserNode | null {
    return this.tx?.analyser ?? null;
  }

  pickingFile(): void {
    this.machine.pickingFile();
  }

  cancelPicking(): void {
    if (this.snapshot().state === 'file-picker') this.machine.reset();
  }

  /** Reads metadata (incl. SHA-256), plans the broadcast and starts playing it. */
  async broadcast(file: File): Promise<void> {
    await this.stop(false);
    this.machine.initializing();
    try {
      if (file.size === 0) throw new Error('The file is empty.');
      if (file.size > ROBUST_MAX_FILE)
        throw new Error(
          `This test build sends files up to ${ROBUST_MAX_FILE / 1024} KB over the robust sound mode. Larger files need the high-speed mode coming in Phase 3.`,
        );
      // Same file again keeps the session, so receivers can fill gaps from a second pass.
      const same = this.file && this.meta && sameFile(this.file, file);
      const meta = same
        ? this.meta!
        : await createMetadata(file, { chunkSize: ROBUST_CHUNK_SIZE, mode: TransferMode.Robust, fec: 0 });
      this.file = file;
      this.meta = meta;
      await this.play(meta, file);
    } catch (err) {
      this.machine.fail((err as Error).message);
    }
  }

  /** Broadcast the same file again with the same session id. */
  async again(): Promise<void> {
    if (!this.file || !this.meta) return;
    await this.stop(false);
    await this.play(this.meta, this.file);
  }

  async stop(markCancelled = true): Promise<void> {
    const tx = this.tx;
    this.tx = null;
    this.release?.();
    this.release = null;
    if (markCancelled) this.machine.cancel();
    await tx?.stop();
  }

  reset(): void {
    void this.stop(false);
    this.file = this.meta = this.plan = null;
    this.outgoing.set(null);
    this.machine.reset();
  }

  private async play(meta: MetadataFrame, file: File): Promise<void> {
    const plan = (this.plan = new BroadcastPlan(meta, file, (n) => robustAirtime(n), ROBUST_SCHEDULE));
    this.outgoing.set({
      name: meta.name,
      mimeType: meta.mimeType,
      size: meta.fileSize,
      totalChunks: meta.totalChunks,
      duration: plan.totalDuration,
      sessionId: meta.sessionId,
    });
    const tx = new Transmitter(
      plan,
      (t) => {
        this.machine.tick(t);
        if (this.snapshot().state === 'completed') this.finish(tx);
      },
      (e) => this.machine.fail(`Broadcast failed: ${e.message}`),
    );
    this.tx = tx;
    this.machine.start(plan);
    await tx.start();
    this.release = await keepAwake();
  }

  private finish(tx: Transmitter): void {
    if (this.tx !== tx) return;
    this.tx = null;
    this.release?.();
    this.release = null;
  }
}

function sameFile(a: File, b: File): boolean {
  return a.name === b.name && a.size === b.size && a.lastModified === b.lastModified && a.type === b.type;
}
