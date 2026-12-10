import { describe, expect, it } from 'vitest';
import { DEFAULT_FSK, FskReceiver, modulateFrame } from '@airbit/dsp';
import { createMetadata, encodeFrame, TransferMode } from '@airbit/protocol';
import {
  airbitFraming,
  BroadcastPlan,
  ReceiverMachine,
  type ReceiverSnapshot,
  robustAirtime,
  ROBUST_CHUNK_SIZE,
  ROBUST_MAX_FILE,
  ROBUST_SCHEDULE,
  SenderMachine,
} from '../src/index';

const RATE = 48000;

let seed = 99;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

function makeFile(size: number, name = 'notes.txt', type = 'text/plain') {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return { file: Object.assign(new Blob([bytes], { type }), { name }), bytes };
}

async function robustPlan(size: number, name?: string) {
  const { file, bytes } = makeFile(size, name);
  const meta = await createMetadata(file, { chunkSize: ROBUST_CHUNK_SIZE, mode: TransferMode.Robust, fec: 0 });
  return { plan: new BroadcastPlan(meta, file, (n) => robustAirtime(n), ROBUST_SCHEDULE), bytes };
}

/** Renders the plan's frames to audio, optionally dropping some frames (simulated loss). */
async function render(plan: BroadcastPlan, drop: (i: number) => boolean = () => false) {
  const parts: Float32Array[] = [];
  for (let i = 0; i < plan.frames.length; i++) {
    const audio = modulateFrame(await plan.frameBytes(i), DEFAULT_FSK, RATE);
    parts.push(drop(i) ? new Float32Array(audio.length) : audio);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

/** Crude room: attenuation, 7 ms echo, white noise, an audible interferer. */
function room(x: Float32Array, lead = 0.4): Float32Array {
  const pad = Math.round(lead * RATE);
  const echo = Math.round(0.007 * RATE);
  const y = new Float32Array(pad + x.length + RATE / 2);
  for (let i = 0; i < y.length; i++) {
    const j = i - pad;
    const s = (x[j] ?? 0) + 0.4 * (x[j - echo] ?? 0);
    y[i] = 0.03 * s + 0.003 * gauss() + 0.05 * Math.sin((2 * Math.PI * 440 * i) / RATE);
  }
  return y;
}

/** Runs audio through FskReceiver -> ReceiverMachine with a clock driven by the sample count. */
async function listen(audio: Float32Array, from = 0) {
  let sample = 0;
  const m = new ReceiverMachine({ now: () => sample / RATE });
  const seen: ReceiverSnapshot[] = [];
  m.subscribe((s) => seen.push(s));
  m.initializing();
  m.scanning();
  const rx = new FskReceiver(DEFAULT_FSK, RATE, (e) => {
    if (e.type === 'progress') m.input(e);
    else if (e.type === 'message') m.input({ type: 'frame', bytes: e.payload, snrDb: e.snrDb });
    else if (e.type === 'error') m.input({ type: 'frame-error', reason: e.reason });
  }, { framing: airbitFraming() });
  for (let i = from; i < audio.length; i += 128) {
    rx.push(audio.subarray(i, i + 128));
    sample = i;
  }
  await new Promise((r) => setTimeout(r, 20)); // SHA-256 verification is async
  return { m, seen };
}

describe('robust-mode transfer over simulated sound', () => {
  it('discovers metadata, receives every chunk and verifies SHA-256', async () => {
    const { plan, bytes } = await robustPlan(300);
    const { m, seen } = await listen(room(await render(plan)));
    const states = [...new Set(seen.map((s) => s.state))];
    expect(states).toEqual(['idle', 'initializing', 'scanning', 'metadata-detected', 'transferring', 'verifying', 'completed']);
    expect(seen.some((s) => s.radar === 'signal')).toBe(true);
    expect(m.snapshot.file).toMatchObject({ name: 'notes.txt', extension: 'txt', mimeType: 'text/plain', size: 300, totalChunks: 5 });
    expect(m.result).toEqual(bytes);
    expect(m.snapshot.bytesPerSec).toBeGreaterThan(5);
  }, 60_000);

  it('joins a broadcast already in progress', async () => {
    const { plan, bytes } = await robustPlan(640);
    const audio = room(await render(plan), 0);
    // start listening in the middle of the second chunk: metadata repeats every 4 chunks
    const startAt = Math.round((plan.frames[3]!.start + 1) * RATE);
    const { m } = await listen(audio, startAt);
    expect(m.snapshot.state).not.toBe('completed'); // missed chunks 0-1 on this pass
    expect(m.snapshot.file?.size).toBe(640);
    expect(m.snapshot.missingChunks).toBe(2);
    expect(m.snapshot.note).toMatch(/2 of 10 chunks missed/);
    void bytes;
  }, 60_000);

  it('fills gaps from a second pass of the same session', async () => {
    const { plan, bytes } = await robustPlan(256);
    const lossy = await render(plan, (i) => plan.frames[i]!.item.kind === 'chunk' && i % 2 === 0);
    const clean = await render(plan);
    const both = new Float32Array(lossy.length + clean.length);
    both.set(lossy);
    both.set(clean, lossy.length);
    const { m } = await listen(room(both));
    expect(m.snapshot.state).toBe('completed');
    expect(m.result).toEqual(bytes);
  }, 60_000);

  it('ignores noise and never leaves scanning', async () => {
    const noise = new Float32Array(RATE * 20);
    for (let i = 0; i < noise.length; i++) noise[i] = 0.02 * gauss() + (i % RATE < 1500 ? 0.4 * gauss() : 0);
    const { seen } = await listen(noise);
    expect(seen.every((s) => s.radar === 'idle' || s.radar === 'initializing' || s.radar === 'scanning')).toBe(true);
  }, 60_000);

  it('shows the card but refuses an OFDM-mode broadcast it cannot decode', async () => {
    const { file } = makeFile(2000, 'big.zip', 'application/zip');
    const meta = await createMetadata(file, { mode: TransferMode.Ofdm });
    const audio = room(modulateFrame(encodeFrame(meta), DEFAULT_FSK, RATE));
    const { m } = await listen(audio);
    expect(m.snapshot.state).toBe('failed');
    expect(m.snapshot.file?.name).toBe('big.zip');
    expect(m.snapshot.note).toMatch(/OFDM/);
  }, 60_000);
});

describe('BroadcastPlan and SenderMachine', () => {
  it('sends metadata first, tracks chunk progress and completes', async () => {
    const { plan } = await robustPlan(300);
    expect(plan.frames.slice(0, 2).map((f) => f.item.kind)).toEqual(['metadata', 'metadata']);
    expect(plan.frames.at(-1)!.item.kind).toBe('end');
    const s = new SenderMachine();
    s.start(plan);
    expect(s.snapshot.state).toBe('broadcasting-metadata');
    const firstChunk = plan.frames.find((f) => f.item.kind === 'chunk')!;
    s.tick(firstChunk.start + firstChunk.duration + 0.01);
    expect(s.snapshot.state).toBe('broadcasting-chunks');
    expect(s.snapshot.progress!.chunksSent).toBe(1);
    s.tick(plan.totalDuration + 0.1);
    expect(s.snapshot.state).toBe('completed');
    expect(s.snapshot.progress!.bytesSent).toBe(300);
  });

  it('frame sizes in the plan match the encoded frames', async () => {
    const { plan } = await robustPlan(150);
    for (let i = 0; i < plan.frames.length; i++) expect((await plan.frameBytes(i)).length).toBe(plan.frames[i]!.bytes);
  });

  it('plans a broadcast at the robust-mode size cap', async () => {
    const { plan } = await robustPlan(ROBUST_MAX_FILE);
    expect(plan.meta.totalChunks).toBe(16384);
    expect(plan.progressAt(plan.totalDuration + 1).bytesSent).toBe(ROBUST_MAX_FILE);
    console.log(`INFO  1 MiB robust broadcast: ${(plan.totalDuration / 3600).toFixed(1)} h on air`);
  });
});
