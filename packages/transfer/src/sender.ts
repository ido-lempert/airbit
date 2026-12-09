import type { BroadcastPlan, PlanProgress } from './plan';

/** Sender states from the spec. */
export type SenderState =
  | 'idle'
  | 'file-picker'
  | 'initializing'
  | 'broadcasting-metadata'
  | 'broadcasting-chunks'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface SenderSnapshot {
  state: SenderState;
  progress: PlanProgress | null;
  /** Average payload rate over the elapsed broadcast so far. */
  bytesPerSec: number;
  note: string;
}

/**
 * Framework-free sender state machine. The audio adapter reports elapsed
 * airtime with `tick`; the state follows the plan (metadata first, then
 * chunks), so the UI never has to look at audio internals.
 */
export class SenderMachine {
  private snap: SenderSnapshot = { state: 'idle', progress: null, bytesPerSec: 0, note: '' };
  private listeners = new Set<(s: SenderSnapshot) => void>();
  private plan: BroadcastPlan | null = null;

  get snapshot(): SenderSnapshot {
    return this.snap;
  }

  subscribe(fn: (s: SenderSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.snap);
    return () => this.listeners.delete(fn);
  }

  pickingFile(): void {
    this.plan = null;
    this.set({ state: 'file-picker', progress: null, bytesPerSec: 0, note: '' });
  }

  initializing(): void {
    this.set({ state: 'initializing', note: 'Preparing the file…' });
  }

  start(plan: BroadcastPlan): void {
    this.plan = plan;
    this.snap = { ...this.snap, state: 'broadcasting-metadata' };
    this.tick(0);
  }

  tick(elapsed: number): void {
    if (!this.plan || this.isFinal) return;
    const progress = this.plan.progressAt(elapsed);
    const state: SenderState =
      progress.phase === 'done' ? 'completed' : progress.phase === 'chunks' ? 'broadcasting-chunks' : 'broadcasting-metadata';
    this.set({
      state,
      progress,
      bytesPerSec: elapsed > 0 ? progress.bytesSent / elapsed : 0,
      note: state === 'completed' ? 'Broadcast finished.' : '',
    });
  }

  cancel(): void {
    if (this.isFinal) return;
    this.set({ state: 'cancelled', note: 'Broadcast stopped.' });
  }

  fail(note: string): void {
    this.set({ state: 'failed', note });
  }

  reset(): void {
    this.plan = null;
    this.set({ state: 'idle', progress: null, bytesPerSec: 0, note: '' });
  }

  private get isFinal(): boolean {
    const s = this.snap.state;
    return s === 'completed' || s === 'failed' || s === 'cancelled';
  }

  private set(patch: Partial<SenderSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn(this.snap);
  }
}
