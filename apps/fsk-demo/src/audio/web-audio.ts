/**
 * Web Audio adapter: the only place that touches AudioContext, getUserMedia
 * and the speaker. The UI talks to this; this talks to the framework-free core.
 */
import { DEFAULT_FSK, FskConfig, ReceiverEvent, modulateMessage } from '@airbit/dsp';
import rxWorkletCode from 'virtual:rx-worklet';

// The worklet is inlined as text and loaded from a Blob URL, so no extra file is fetched.
let rxWorkletUrl: string | null = null;
function workletUrl(): string {
  rxWorkletUrl ??= URL.createObjectURL(new Blob([rxWorkletCode], { type: 'text/javascript' }));
  return rxWorkletUrl;
}

export type AdapterEvent = ReceiverEvent | { type: 'ready'; sampleRate: number };

let ctx: AudioContext | null = null;

/** Must be called from a user gesture (tap) the first time, for iOS/Chrome autoplay rules. */
export async function getContext(): Promise<AudioContext> {
  if (!ctx) {
    // Ask for 48 kHz; the browser may ignore it and use the hardware rate.
    // The core adapts to whatever rate we actually get.
    try {
      ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    } catch {
      ctx = new AudioContext();
    }
  }
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}

export class Listener {
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;

  constructor(private readonly onEvent: (e: AdapterEvent) => void) {}

  async start(): Promise<void> {
    const ac = await getContext();
    // Voice processing (echo cancellation, noise suppression, AGC) filters out
    // near-ultrasonic sound, so it must be off.
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });
    await ac.audioWorklet.addModule(workletUrl());
    this.source = ac.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ac, 'airbit-rx', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
    this.node.port.onmessage = (m: MessageEvent<AdapterEvent>) => this.onEvent(m.data);
    // Some browsers only pull audio through nodes connected to the output.
    // Route through a muted gain so nothing is actually played.
    this.sink = ac.createGain();
    this.sink.gain.value = 0;
    this.source.connect(this.node).connect(this.sink).connect(ac.destination);
  }

  stop(): void {
    this.node?.port.close();
    this.source?.disconnect();
    this.node?.disconnect();
    this.sink?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = this.source = this.node = this.sink = null;
  }

  /** Settings the browser actually applied (useful to check AEC/NS really are off). */
  trackSettings(): MediaTrackSettings | null {
    return this.stream?.getAudioTracks()[0]?.getSettings() ?? null;
  }
}

/**
 * Plays one message. Resolves when playback ends.
 * GUESS: a pre-rendered AudioBuffer is simpler and glitch-free for short
 * messages; streaming TX through a worklet can come with Phase 3 file transfer.
 */
export async function broadcast(
  payload: Uint8Array,
  cfg: FskConfig = DEFAULT_FSK,
): Promise<{ duration: number; stop: () => void; done: Promise<void> }> {
  const ac = await getContext();
  const samples = modulateMessage(payload, cfg, ac.sampleRate);
  const buffer = ac.createBuffer(1, samples.length, ac.sampleRate);
  buffer.getChannelData(0).set(samples);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  src.connect(ac.destination);
  const done = new Promise<void>((resolve) => (src.onended = () => resolve()));
  src.start();
  return { duration: buffer.duration, stop: () => src.stop(), done };
}
