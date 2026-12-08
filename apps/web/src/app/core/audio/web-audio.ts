/**
 * Web Audio adapter: the only code that touches AudioContext, getUserMedia,
 * AudioWorklet and the speaker. Framework-free; Angular services wrap it.
 */
import { DEFAULT_FSK, modulateFrame, type ReceiverEvent } from '@airbit/dsp';
import type { BroadcastPlan } from '@airbit/transfer';
import rxWorkletCode from './rx-worklet.generated';

export type ListenerEvent = ReceiverEvent | { type: 'ready'; sampleRate: number };

let ctx: AudioContext | null = null;
let workletUrl: string | null = null;
const workletLoaded = new WeakSet<AudioContext>();

/** Must first be called from a tap: iOS and Chrome only start audio after a user gesture. */
export async function audioContext(): Promise<AudioContext> {
  if (!ctx) {
    try {
      ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    } catch {
      ctx = new AudioContext();
    }
  }
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}

export function audioSupport(): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (!window.isSecureContext) problems.push('Not a secure (HTTPS) page, so the microphone is blocked.');
  if (typeof AudioContext === 'undefined') problems.push('Web Audio is not available.');
  else if (!('audioWorklet' in AudioContext.prototype)) problems.push('AudioWorklet is not available.');
  if (!navigator.mediaDevices?.getUserMedia) problems.push('Microphone access is not available.');
  return { ok: problems.length === 0, problems };
}

/** Microphone -> AudioWorklet (FSK receiver) -> events on the main thread. */
export class Listener {
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;

  constructor(private readonly onEvent: (e: ListenerEvent) => void) {}

  async start(): Promise<void> {
    const ac = await audioContext();
    // Voice processing filters out near-ultrasound, so all of it must be off.
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    if (!workletLoaded.has(ac)) {
      workletUrl ??= URL.createObjectURL(new Blob([rxWorkletCode], { type: 'text/javascript' }));
      await ac.audioWorklet.addModule(workletUrl);
      workletLoaded.add(ac);
    }
    this.source = ac.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ac, 'airbit-rx', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
    this.node.port.onmessage = (m: MessageEvent<ListenerEvent>) => this.onEvent(m.data);
    // Some browsers only pull audio through nodes that reach the output: route via a muted gain.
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

  trackSettings(): MediaTrackSettings | null {
    return this.stream?.getAudioTracks()[0]?.getSettings() ?? null;
  }
}

const LOOKAHEAD_SEC = 4;
const TICK_MS = 100;

/**
 * Plays a BroadcastPlan frame by frame on the AudioContext timeline. Each
 * frame is read from the file and modulated just before it is due, so long
 * broadcasts never sit in memory. Time comes from the audio clock, so the
 * progress shown matches what is actually on air.
 */
export class Transmitter {
  private ac: AudioContext | null = null;
  private t0 = 0;
  private next = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private scheduling = false;
  private stopped = false;
  /** Output level for the waveform view. */
  analyser: AnalyserNode | null = null;

  constructor(
    private readonly plan: BroadcastPlan,
    private readonly onTick: (elapsed: number) => void,
    private readonly onError: (err: Error) => void,
  ) {}

  async start(): Promise<void> {
    const ac = (this.ac = await audioContext());
    this.analyser = ac.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.connect(ac.destination);
    this.t0 = ac.currentTime + 0.2;
    await this.schedule();
    this.timer = setInterval(() => {
      this.onTick(this.elapsed);
      void this.schedule();
      if (this.elapsed > this.plan.totalDuration + 0.2) this.dispose();
    }, TICK_MS);
  }

  get elapsed(): number {
    return this.ac ? Math.max(0, this.ac.currentTime - this.t0) : 0;
  }

  /** Stops immediately, then tells receivers with one END(cancelled) frame. */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.dispose();
    const ac = this.ac;
    if (!ac) return;
    const done = this.play(this.plan.cancelFrame(), ac.currentTime + 0.05);
    await new Promise<void>((r) => (done.onended = () => r()));
  }

  private dispose(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* not started yet */
      }
    }
    this.sources = [];
  }

  private async schedule(): Promise<void> {
    if (this.scheduling || this.stopped || !this.ac) return;
    this.scheduling = true;
    try {
      while (!this.stopped && this.next < this.plan.frames.length) {
        const f = this.plan.frames[this.next]!;
        if (f.start > this.elapsed + LOOKAHEAD_SEC) break;
        const bytes = await this.plan.frameBytes(this.next);
        if (this.stopped) break;
        const src = this.play(bytes, this.t0 + f.start);
        this.sources.push(src);
        src.onended = () => (this.sources = this.sources.filter((s) => s !== src));
        this.next++;
      }
    } catch (e) {
      this.dispose();
      this.onError(e as Error);
    } finally {
      this.scheduling = false;
    }
  }

  private play(frame: Uint8Array, when: number): AudioBufferSourceNode {
    const ac = this.ac!;
    const samples = modulateFrame(frame, DEFAULT_FSK, ac.sampleRate);
    const buffer = ac.createBuffer(1, samples.length, ac.sampleRate);
    buffer.getChannelData(0).set(samples);
    const src = ac.createBufferSource();
    src.buffer = buffer;
    src.connect(this.analyser ?? ac.destination);
    src.start(Math.max(when, ac.currentTime));
    return src;
  }
}

/** Keeps the screen on during a transfer where the Screen Wake Lock API exists. */
export async function keepAwake(): Promise<() => void> {
  type Sentinel = { release(): Promise<void> };
  const wl = (navigator as unknown as { wakeLock?: { request(t: 'screen'): Promise<Sentinel> } }).wakeLock;
  const sentinel = await wl?.request('screen').catch(() => null);
  return () => void sentinel?.release().catch(() => {});
}
