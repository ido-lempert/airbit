/// <reference lib="webworker" />
/**
 * AudioWorklet running the framework-free FSK receiver on microphone audio,
 * with Airbit v1 framing so only valid protocol frames get through.
 * Bundled separately by scripts/build-worklet.mjs and loaded from a Blob URL.
 */
import { DEFAULT_FSK, FskReceiver, type ReceiverEvent } from '@airbit/dsp';
import { airbitFraming } from '@airbit/transfer/robust';

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class AirbitRxProcessor extends AudioWorkletProcessor {
  private readonly rx: FskReceiver;

  constructor() {
    super();
    this.rx = new FskReceiver(
      DEFAULT_FSK,
      sampleRate,
      (e: ReceiverEvent) => {
        if (e.type === 'message') this.port.postMessage(e, [e.payload.buffer as ArrayBuffer]);
        else this.port.postMessage(e);
      },
      { framing: airbitFraming() },
    );
    this.port.postMessage({ type: 'ready', sampleRate });
  }

  process(inputs: Float32Array[][]): boolean {
    const ch = inputs[0]?.[0];
    if (ch) this.rx.push(ch);
    return true;
  }
}

registerProcessor('airbit-rx', AirbitRxProcessor);
