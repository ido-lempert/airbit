import { BITS_PER_SYMBOL, FskConfig, toneFrequency } from '../config';
import { symbolsToBytes } from '../protocol/frame';
import { LinkFraming, phase1Framing } from '../protocol/framing';
import { goertzelPower } from './goertzel';

export type ReceiverState = 'scanning' | 'locking' | 'decoding';

export type ReceiverEvent =
  | { type: 'preamble'; snrDb: number; atSample: number }
  /** A frame byte arrived and the framing still accepts the frame. total is 0 until known. */
  | { type: 'progress'; bytes: number; total: number; snrDb: number }
  | { type: 'message'; payload: Uint8Array; snrDb: number; durationSec: number }
  | { type: 'error'; reason: 'bad-header' | 'bad-crc' | 'signal-lost'; snrDb: number; bytes: number }
  | { type: 'level'; state: ReceiverState; toneDb: number[]; floorDb: number };

/** Detection tuning. GUESS values, to be tuned on real phones. */
export interface DetectorTuning {
  /** Expected tone must beat every other tone by this power ratio in each preamble slot. */
  dominance: number;
  /** Expected tone must exceed the running noise floor by this power ratio. */
  minSnr: number;
  /** Number of preamble slots that may fail the test (0 = all must pass). */
  allowedMisses: number;
  /** Absolute power floor (ignore near-silence). */
  minPower: number;
  /** Seconds between 'level' events. 0 disables them. */
  levelInterval: number;
  /** Give up on a frame after this many consecutive data symbols near the noise floor. */
  lostSymbols: number;
  /** A data symbol counts as "near the floor" below this power ratio over the noise floor. */
  lostSnr: number;
}

export const DEFAULT_TUNING: DetectorTuning = {
  dominance: 4, // 6 dB
  minSnr: 10, // 10 dB
  allowedMisses: 1,
  minPower: 1e-9, // about -90 dBFS
  levelInterval: 0.1,
  lostSymbols: 6,
  lostSnr: 3, // ~5 dB
};

export interface ReceiverOptions {
  tuning?: Partial<DetectorTuning>;
  /** How frames are delimited after the preamble. Default: Phase 1 framing. */
  framing?: LinkFraming;
}

const HOPS_PER_SYMBOL = 8;
const HISTORY = 128; // hops of tone energies kept (must exceed preamble span + lock window)

/**
 * Streaming FSK receiver. Feed it microphone samples with push(); it calls
 * onEvent for preamble detections, decoded messages, errors and level meters.
 *
 * Pure TypeScript: no DOM, no Web Audio, no framework. Runs inside an
 * AudioWorklet in the browser and directly under Node in the tests.
 *
 * How it works:
 * 1. Every 1/8 symbol ("hop") it measures the power of each tone over the
 *    last full symbol of audio (Goertzel).
 * 2. Scanning: at each hop it checks whether the 8 symbol slots ending now
 *    match the preamble tone sequence, each slot's tone dominating the others
 *    and standing above the noise floor. Random noise, speech or music almost
 *    never produces that exact high-band sequence.
 * 3. Locking: once matched, it keeps checking for one more symbol and takes
 *    the hop with the best score as the symbol boundary.
 * 4. Decoding: reads each data symbol from the sample buffer at its exact
 *    position (ignoring a guard at both edges), picks the strongest tone,
 *    reads the length byte, then the rest of the frame, and checks the CRC.
 */
export class FskReceiver {
  private readonly ring: Float32Array;
  private readonly mask: number;
  private written = 0; // total samples pushed

  private readonly symLen: number;
  private readonly hopLen: number;
  private readonly freqs: number[];
  private readonly bitsPerSymbol: number;

  private nextHopEnd: number;
  private hopIndex = 0;
  private readonly hopEnergy: Float32Array; // HISTORY x toneCount
  private readonly hopEndSample: Float64Array;

  private noiseFloor = 1e-8;
  private state: ReceiverState = 'scanning';

  // locking
  private lockBestScore = -Infinity;
  private lockBestHop = 0;
  private lockBestSnr = 0;
  private lockHopsLeft = 0;

  // decoding
  private dataStart = 0; // sample index where data symbol 0 begins
  private symbols: number[] = [];
  private frameBytes = 0; // 0 = not known yet
  private bytes: number[] = [];
  private weakRun = 0;
  private snrDb = 0;
  private preambleStart = 0;

  private nextLevelAt = 0;
  private readonly tuning: DetectorTuning;
  private readonly framing: LinkFraming;

  constructor(
    private readonly cfg: FskConfig,
    private readonly sampleRate: number,
    private readonly onEvent: (e: ReceiverEvent) => void,
    opts: ReceiverOptions | DetectorTuning = {},
  ) {
    const o: ReceiverOptions = 'dominance' in opts ? { tuning: opts } : opts;
    this.tuning = { ...DEFAULT_TUNING, ...o.tuning };
    this.framing = o.framing ?? phase1Framing(cfg.maxPayload);
    this.symLen = cfg.symbolDuration * sampleRate;
    this.hopLen = this.symLen / HOPS_PER_SYMBOL;
    this.freqs = Array.from({ length: cfg.toneCount }, (_, t) => toneFrequency(cfg, t));
    this.bitsPerSymbol = BITS_PER_SYMBOL(cfg);
    const need = Math.ceil(this.symLen * (cfg.preamble.length + 4));
    let size = 1;
    while (size < need * 2) size <<= 1;
    this.ring = new Float32Array(size);
    this.mask = size - 1;
    this.nextHopEnd = Math.ceil(this.symLen);
    this.hopEnergy = new Float32Array(HISTORY * cfg.toneCount);
    this.hopEndSample = new Float64Array(HISTORY);
  }

  get currentState(): ReceiverState {
    return this.state;
  }

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i++) {
      this.ring[this.written & this.mask] = samples[i];
      this.written++;
      if (this.written >= this.nextHopEnd) this.onHop();
      if (this.state === 'decoding') this.tryDecodeSymbol();
    }
  }

  reset(): void {
    this.state = 'scanning';
    this.symbols = [];
    this.bytes = [];
    this.frameBytes = 0;
    this.weakRun = 0;
  }

  // ---------------------------------------------------------------- hops

  private onHop(): void {
    const end = this.written;
    const len = Math.round(this.symLen);
    const start = end - len;
    const slot = this.hopIndex % HISTORY;
    const base = slot * this.cfg.toneCount;
    for (let t = 0; t < this.freqs.length; t++) {
      this.hopEnergy[base + t] = goertzelPower(this.ring, this.mask, start, len, this.freqs[t], this.sampleRate);
    }
    this.hopEndSample[slot] = end;
    this.updateNoiseFloor(base);

    if (this.state === 'scanning' || this.state === 'locking') this.detect();

    this.emitLevel(base, end);
    this.hopIndex++;
    this.nextHopEnd = Math.round(Math.ceil(this.symLen) + this.hopIndex * this.hopLen);
  }

  private updateNoiseFloor(base: number): void {
    // Second-smallest tone power is a decent noise estimate even while one
    // tone is being transmitted. Fall fast, rise slowly.
    const e = Array.from(this.hopEnergy.subarray(base, base + this.cfg.toneCount)).sort((a, b) => a - b);
    const sample = e[1] ?? e[0];
    const alpha = sample < this.noiseFloor ? 0.05 : 0.002;
    this.noiseFloor += alpha * (sample - this.noiseFloor);
    if (this.noiseFloor < 1e-12) this.noiseFloor = 1e-12;
  }

  private detect(): void {
    const p = this.cfg.preamble;
    const span = (p.length - 1) * HOPS_PER_SYMBOL;
    if (this.hopIndex < span) return;

    let misses = 0;
    let score = 0;
    let snrSum = 0;
    for (let k = 0; k < p.length; k++) {
      const hop = this.hopIndex - (p.length - 1 - k) * HOPS_PER_SYMBOL;
      const base = (hop % HISTORY) * this.cfg.toneCount;
      const expected = this.hopEnergy[base + p[k]];
      let other = 0;
      for (let t = 0; t < this.cfg.toneCount; t++) {
        if (t !== p[k]) other = Math.max(other, this.hopEnergy[base + t]);
      }
      const dom = expected / (other + 1e-15);
      const snr = expected / this.noiseFloor;
      if (dom < this.tuning.dominance || snr < this.tuning.minSnr || expected < this.tuning.minPower) {
        misses++;
        if (misses > this.tuning.allowedMisses) break;
      }
      score += Math.log(Math.max(dom, 1e-3));
      snrSum += snr;
    }
    const matched = misses <= this.tuning.allowedMisses;

    if (this.state === 'scanning') {
      if (!matched) return;
      this.state = 'locking';
      this.lockBestScore = -Infinity;
      this.lockHopsLeft = HOPS_PER_SYMBOL;
    }

    // locking: keep the best-scoring hop within one symbol of first match
    if (matched && score > this.lockBestScore) {
      this.lockBestScore = score;
      this.lockBestHop = this.hopIndex;
      this.lockBestSnr = 10 * Math.log10(snrSum / p.length);
    }
    if (--this.lockHopsLeft <= 0) this.startDecoding();
  }

  private startDecoding(): void {
    const end = this.hopEndSample[this.lockBestHop % HISTORY];
    this.dataStart = end;
    this.preambleStart = end - this.symLen * this.cfg.preamble.length;
    this.snrDb = this.lockBestSnr;
    this.symbols = [];
    this.bytes = [];
    this.frameBytes = 0;
    this.weakRun = 0;
    this.state = 'decoding';
    this.onEvent({ type: 'preamble', snrDb: round1(this.snrDb), atSample: Math.round(this.preambleStart) });
    this.tryDecodeSymbol();
  }

  // ---------------------------------------------------------------- data

  private tryDecodeSymbol(): void {
    const n = this.symbols.length;
    const symStart = this.dataStart + n * this.symLen;
    const guard = this.symLen * this.cfg.guardFraction;
    const winStart = Math.round(symStart + guard);
    const winEnd = Math.round(symStart + this.symLen - guard);
    if (this.written < winEnd) return;

    let best = 0;
    let bestP = -1;
    for (let t = 0; t < this.freqs.length; t++) {
      const pw = goertzelPower(this.ring, this.mask, winStart, winEnd - winStart, this.freqs[t], this.sampleRate);
      if (pw > bestP) {
        bestP = pw;
        best = t;
      }
    }
    this.symbols.push(best);

    // Sender stopped mid-frame (cancelled, walked away): don't decode noise for seconds.
    this.weakRun = bestP < this.noiseFloor * this.tuning.lostSnr ? this.weakRun + 1 : 0;
    if (this.weakRun >= this.tuning.lostSymbols) return this.fail('signal-lost');

    const perByte = 8 / this.bitsPerSymbol;
    if (this.symbols.length % perByte !== 0) return;
    this.bytes.push(symbolsToBytes(this.symbols.slice(-perByte), this.bitsPerSymbol)[0]!);

    if (this.frameBytes === 0) {
      const n = this.framing.frameLength(Uint8Array.from(this.bytes));
      if (n < 0 || n > this.framing.maxFrameBytes || (n > 0 && n < this.bytes.length)) return this.fail('bad-header');
      this.frameBytes = n;
    }
    this.onEvent({ type: 'progress', bytes: this.bytes.length, total: this.frameBytes, snrDb: round1(this.snrDb) });

    if (this.frameBytes > 0 && this.bytes.length === this.frameBytes) {
      const payload = this.framing.unwrap(Uint8Array.from(this.bytes));
      if (payload) {
        this.onEvent({
          type: 'message',
          payload,
          snrDb: round1(this.snrDb),
          durationSec: (winEnd - this.preambleStart) / this.sampleRate,
        });
        this.reset();
      } else {
        this.fail('bad-crc');
      }
    }
  }

  private fail(reason: 'bad-header' | 'bad-crc' | 'signal-lost'): void {
    this.onEvent({ type: 'error', reason, snrDb: round1(this.snrDb), bytes: this.bytes.length });
    this.reset();
  }

  // ---------------------------------------------------------------- meter

  private emitLevel(base: number, end: number): void {
    if (this.tuning.levelInterval <= 0 || end < this.nextLevelAt) return;
    this.nextLevelAt = end + this.tuning.levelInterval * this.sampleRate;
    const toneDb: number[] = [];
    for (let t = 0; t < this.cfg.toneCount; t++) toneDb.push(round1(toDb(this.hopEnergy[base + t])));
    this.onEvent({ type: 'level', state: this.state, toneDb, floorDb: round1(toDb(this.noiseFloor)) });
  }
}

const toDb = (p: number): number => 10 * Math.log10(p + 1e-15);
const round1 = (x: number): number => Math.round(x * 10) / 10;
