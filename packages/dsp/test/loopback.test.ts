/**
 * Offline loopback tests for the Phase 1 FSK core (no browser needed).
 * Run: npm test
 *
 * Simulates the acoustic path crudely: attenuation, white noise, an audible
 * band "speech/music" interferer, random start offset, a short echo, and a
 * sender/receiver sample-rate mismatch (44.1 kHz phone -> 48 kHz phone).
 */
import { DEFAULT_FSK, FskReceiver, ReceiverEvent, modulateMessage, airtime } from '../src';

const enc = new TextEncoder();
const dec = new TextDecoder();

let seed = 12345;
function rand(): number {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
}
function gauss(): number {
  return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
}

/** Linear-interpolation resample (simulates different device clocks). */
function resample(x: Float32Array, fromRate: number, toRate: number): Float32Array {
  const n = Math.floor((x.length * toRate) / fromRate);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (i * fromRate) / toRate;
    const i0 = Math.floor(t);
    const f = t - i0;
    y[i] = (x[i0] ?? 0) * (1 - f) + (x[i0 + 1] ?? 0) * f;
  }
  return y;
}

interface Channel {
  gain: number;
  noise: number; // white noise std
  interferer: number; // amplitude of audible-band tones
  echo: number; // echo gain at 7 ms
  lead: number; // seconds of noise before the signal
}

function channel(tx: Float32Array, rate: number, ch: Channel): Float32Array {
  const lead = Math.round(ch.lead * rate);
  const out = new Float32Array(lead + tx.length + rate * 0.3);
  const echoDelay = Math.round(0.007 * rate);
  for (let i = 0; i < out.length; i++) {
    const j = i - lead;
    let s = 0;
    if (j >= 0 && j < tx.length) s += ch.gain * tx[j];
    const k = j - echoDelay;
    if (k >= 0 && k < tx.length) s += ch.echo * ch.gain * tx[k];
    const t = i / rate;
    s += ch.interferer * (Math.sin(2 * Math.PI * 440 * t) + 0.7 * Math.sin(2 * Math.PI * 1830 * t + 1) + 0.5 * Math.sin(2 * Math.PI * 7200 * t));
    s += ch.noise * gauss();
    out[i] = s;
  }
  return out;
}

function receive(samples: Float32Array, rate: number): ReceiverEvent[] {
  const events: ReceiverEvent[] = [];
  const rx = new FskReceiver(DEFAULT_FSK, rate, (e) => e.type !== 'level' && e.type !== 'progress' && events.push(e));
  // feed in 128-sample blocks like an AudioWorklet
  for (let i = 0; i < samples.length; i += 128) rx.push(samples.subarray(i, i + 128));
  return events;
}

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failures++;
}

const messages = ['hi', 'Hello from Airbit!', 'שלום 👋 unicode works', 'x'.repeat(200)];

for (const [txRate, rxRate] of [[48000, 48000], [44100, 48000], [48000, 44100]]) {
  for (const msg of messages) {
    const tx = modulateMessage(enc.encode(msg), DEFAULT_FSK, txRate);
    const air = resample(tx, txRate, rxRate);
    const rxIn = channel(air, rxRate, { gain: 0.02, noise: 0.003, interferer: 0.05, echo: 0.4, lead: 0.37 + rand() });
    const ev = receive(rxIn, rxRate);
    const got = ev.filter((e) => e.type === 'message').map((e) => dec.decode((e as any).payload));
    const snr = ev.find((e) => e.type === 'preamble') as any;
    check(
      `${txRate}->${rxRate} "${msg.slice(0, 20)}${msg.length > 20 ? '…' : ''}" (${enc.encode(msg).length} B, ${airtime(enc.encode(msg).length, DEFAULT_FSK).toFixed(2)} s)`,
      got.length === 1 && got[0] === msg,
      `snr=${snr?.snrDb ?? '-'} dB events=${ev.map((e) => e.type).join(',')}`,
    );
  }
}

// Clock drift: cheap phone crystals can be off by ~100 ppm; test 300 ppm on a 200 B message.
for (const ppm of [300, -300]) {
  const msg = 'd'.repeat(200);
  const tx = modulateMessage(enc.encode(msg), DEFAULT_FSK, 48000);
  const air = resample(tx, 48000, 48000 * (1 + ppm * 1e-6));
  const ev = receive(channel(air, 48000, { gain: 0.02, noise: 0.003, interferer: 0.05, echo: 0.4, lead: 0.5 }), 48000);
  const got = ev.filter((e) => e.type === 'message').map((e) => dec.decode((e as any).payload));
  check(`clock drift ${ppm} ppm, 200 B`, got[0] === msg, ev.map((e) => e.type).join(','));
}

// Two messages back to back.
{
  const a = modulateMessage(enc.encode('first'), DEFAULT_FSK, 48000);
  const b = modulateMessage(enc.encode('second'), DEFAULT_FSK, 48000);
  const both = new Float32Array(a.length + b.length);
  both.set(a);
  both.set(b, a.length);
  const ev = receive(channel(both, 48000, { gain: 0.05, noise: 0.003, interferer: 0.05, echo: 0.3, lead: 0.2 }), 48000);
  const got = ev.filter((e) => e.type === 'message').map((e) => dec.decode((e as any).payload));
  check('back-to-back messages', got.join('|') === 'first|second', got.join('|'));
}

// Sensitivity sweep: find roughly where decoding stops.
{
  const tx = modulateMessage(enc.encode('sensitivity test'), DEFAULT_FSK, 48000);
  const results: string[] = [];
  for (const gainDb of [-50, -60, -65, -70, -75, -80]) {
    const g = 10 ** (gainDb / 20);
    const ok = receive(channel(tx, 48000, { gain: g, noise: 0.001, interferer: 0.05, echo: 0.3, lead: 0.3 }), 48000).some(
      (e) => e.type === 'message',
    );
    results.push(`${gainDb}dB:${ok ? 'ok' : 'miss'}`);
  }
  console.log(`INFO  sensitivity (noise -60 dBFS white): ${results.join(' ')}`);
}

// False positives: 120 s of noise + loud audible interference, plus wideband bursts.
{
  const rate = 48000;
  const n = rate * 120;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    let s = 0.01 * gauss() + 0.3 * Math.sin(2 * Math.PI * 300 * t) * Math.sin(2 * Math.PI * 0.5 * t);
    if (i % rate < 2000) s += 0.5 * gauss(); // clap-like wideband burst every second
    x[i] = s;
  }
  const ev = receive(x, rate);
  const fp = ev.filter((e) => e.type === 'preamble').length;
  check('no false preambles in 120 s of noise, tones and claps', fp === 0, `preambles=${fp}`);
}

// Ultrasonic interferer: a constant tone on one of our frequencies must not trigger.
{
  const rate = 48000;
  const n = rate * 30;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 18750 * i) / rate) + 0.005 * gauss();
  const fp = receive(x, rate).filter((e) => e.type === 'preamble').length;
  check('no false preambles from a steady 18.75 kHz tone', fp === 0, `preambles=${fp}`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
