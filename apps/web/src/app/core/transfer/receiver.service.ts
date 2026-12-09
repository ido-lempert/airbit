import { Injectable, signal } from '@angular/core';
import { DEFAULT_FSK } from '@airbit/dsp';
import { CRC_SIZE, HEADER_SIZE } from '@airbit/protocol';
import { ReceiverMachine, type ReceiverSnapshot, robustAirtime } from '@airbit/transfer';
import { keepAwake, Listener, type ListenerEvent } from '../audio/web-audio';

export interface MicInfo {
  sampleRate: number;
  processingOff: boolean;
  levels: number[];
  floorDb: number;
}

/** Angular face of the framework-free ReceiverMachine + the microphone listener. */
@Injectable({ providedIn: 'root' })
export class ReceiverService {
  private readonly machine = new ReceiverMachine({
    chunkAirtime: (m) => robustAirtime(HEADER_SIZE + 2 + m.chunkSize + CRC_SIZE, DEFAULT_FSK),
  });
  private listener: Listener | null = null;
  private release: (() => void) | null = null;

  readonly snapshot = signal<ReceiverSnapshot>(this.machine.snapshot);
  readonly mic = signal<MicInfo | null>(null);

  constructor() {
    this.machine.subscribe((s) => this.snapshot.set(s));
  }

  get result(): Uint8Array | null {
    return this.machine.result;
  }

  async start(): Promise<void> {
    if (this.listener) return;
    this.machine.initializing();
    const listener = new Listener((e) => this.onEvent(e));
    this.listener = listener;
    try {
      await listener.start();
      const t = listener.trackSettings();
      this.mic.update((m) => ({
        sampleRate: m?.sampleRate ?? 0,
        processingOff: !(t?.echoCancellation || t?.noiseSuppression || t?.autoGainControl),
        levels: m?.levels ?? [],
        floorDb: m?.floorDb ?? -120,
      }));
      this.release = await keepAwake();
    } catch (err) {
      listener.stop();
      this.listener = null;
      const e = err as Error;
      this.machine.fail(
        e.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow it in the browser settings and try again.'
          : `Could not start the microphone: ${e.message}`,
      );
    }
  }

  stop(): void {
    this.listener?.stop();
    this.listener = null;
    this.release?.();
    this.release = null;
    this.machine.stop();
  }

  cancel(): void {
    this.listener?.stop();
    this.listener = null;
    this.release?.();
    this.release = null;
    this.machine.cancel();
  }

  listenAgain(): void {
    if (!this.listener) void this.start().then(() => this.machine.listenAgain());
    else this.machine.listenAgain();
  }

  private onEvent(e: ListenerEvent): void {
    switch (e.type) {
      case 'ready':
        this.mic.update((m) => ({ processingOff: true, levels: [], floorDb: -120, ...m, sampleRate: e.sampleRate }));
        this.machine.scanning();
        return;
      case 'level':
        this.mic.update((m) => (m ? { ...m, levels: e.toneDb, floorDb: e.floorDb } : m));
        return;
      case 'progress':
        this.machine.input(e);
        return;
      case 'message':
        this.machine.input({ type: 'frame', bytes: e.payload, snrDb: e.snrDb });
        return;
      case 'error':
        this.machine.input({ type: 'frame-error', reason: e.reason });
        return;
      case 'preamble':
        return; // not a valid signal until the first frame bytes pass the header check
    }
  }
}
