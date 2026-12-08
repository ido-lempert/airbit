/// <reference lib="webworker" />
/**
 * AudioWorklet that runs the framework-free FskReceiver on microphone audio.
 * Posts ReceiverEvents to the main thread through its MessagePort.
 */
import { DEFAULT_FSK, FskReceiver, ReceiverEvent } from '@airbit/dsp';

// Minimal typings for the AudioWorkletGlobalScope (not in lib.dom).
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class AirbitRxProcessor extends AudioWorkletProcessor {
  private readonly rx: FskReceiver;

  constructor() {
    super();
    this.rx = new FskReceiver(DEFAULT_FSK, sampleRate, (e: ReceiverEvent) => {
      if (e.type === 'message') {
        // transfer the payload bytes instead of copying
        const buf = e.payload.buffer as ArrayBuffer;
        this.port.postMessage(e, [buf]);
      } else {
        this.port.postMessage(e);
      }
    });
    this.port.postMessage({ type: 'ready', sampleRate });
  }

  process(inputs: Float32Array[][]): boolean {
    const ch = inputs[0]?.[0];
    if (ch) this.rx.push(ch);
    return true;
  }
}

registerProcessor('airbit-rx', AirbitRxProcessor);
