/**
 * Headless Chrome check of the built single-file app (apps/web/dist/browser).
 *
 * 1. Renders a real Airbit broadcast of a small file to a WAV (with room
 *    noise) and feeds it to Chrome as the fake microphone. The Listen page
 *    must go scanning -> signal -> metadata -> receiving -> completed, show
 *    the file card, and the saved bytes must match.
 * 2. Picks a file on the Broadcast page and checks the sender states.
 * 3. Checks the page made no JS/CSS requests besides index.html.
 *
 * Run after `npm run build`: npm run e2e -w @airbit/web
 */
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DEFAULT_FSK, modulateFrame } from '@airbit/dsp';
import { createMetadata, TransferMode } from '@airbit/protocol';
import { BroadcastPlan, ROBUST_CHUNK_SIZE, ROBUST_SCHEDULE, robustAirtime } from '@airbit/transfer';

// Playwright is not a project dependency (CI doesn't run this); resolve it from NODE_PATH or node_modules.
const { chromium } = createRequire(import.meta.url)('playwright') as typeof import('playwright');

const RATE = 48000;
const dist = fileURLToPath(new URL('../dist/browser', import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'airbit-e2e-'));

const text = 'Hello from Airbit Phase 2! This file travelled through sound. ✓\n'.repeat(3);
const fileBytes = new TextEncoder().encode(text);

function wav(samples: Float32Array): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.max(-1, Math.min(1, samples[i]!)) * 32767, 44 + i * 2);
  return b;
}

async function renderBroadcast(): Promise<{ path: string; seconds: number }> {
  const file = Object.assign(new Blob([fileBytes], { type: 'text/plain' }), { name: 'hello-phase2.txt' });
  const meta = await createMetadata(file, { chunkSize: ROBUST_CHUNK_SIZE, mode: TransferMode.Robust, fec: 0 });
  const plan = new BroadcastPlan(meta, file, (n) => robustAirtime(n), ROBUST_SCHEDULE);
  const lead = 3 * RATE;
  const out = new Float32Array(lead + Math.ceil((plan.totalDuration + 1) * RATE) + 3 * RATE);
  for (let i = 0; i < plan.frames.length; i++) {
    const a = modulateFrame(await plan.frameBytes(i), DEFAULT_FSK, RATE);
    out.set(a, lead + Math.round(plan.frames[i]!.start * RATE));
  }
  let seed = 1;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5);
  for (let i = 0; i < out.length; i++) out[i] = 0.05 * out[i]! + 0.004 * rnd() + 0.05 * Math.sin((2 * Math.PI * 300 * i) / RATE);
  const path = join(work, 'mic.wav');
  writeFileSync(path, wav(out));
  return { path, seconds: out.length / RATE };
}

const server = createServer((req, res) => {
  const url = req.url?.split('?')[0] ?? '/';
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(join(dist, 'index.html')));
  } else res.writeHead(404).end();
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;

let failures = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
  if (!ok) failures++;
};

const { path: micWav, seconds } = await renderBroadcast();
console.log(`INFO  mic WAV ${seconds.toFixed(1)} s, file ${fileBytes.length} B`);

const browser = await chromium.launch({
  args: [
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${micWav}`,
    '--autoplay-policy=no-user-gesture-required',
  ],
});
try {
  const ctx = await browser.newContext({ acceptDownloads: true });
  await ctx.grantPermissions(['microphone'], { origin: base });
  // Headless Chrome has showSaveFilePicker but no UI for it: test the download fallback (what phones use).
  await ctx.addInitScript(() => delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker);
  const page = await ctx.newPage();
  const requests: string[] = [];
  const errors: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await page.goto(base);
  check('home shows tagline', (await page.textContent('body'))!.includes('Move files through sound.'));
  await page.screenshot({ path: join(work, 'home.png') });

  // ---- Listen
  await page.click('text=Listen');
  const radarStates = new Set<string>();
  // The fake mic loops the WAV, so a missed chunk can still arrive on the next pass.
  const deadline = Date.now() + (2 * seconds + 10) * 1000;
  let done = false;
  while (Date.now() < deadline && !done) {
    const st = await page.getAttribute('.radar', 'data-state').catch(() => null);
    if (st) radarStates.add(st);
    done = st === 'completed' || st === 'failed';
    if (st === 'receiving' && !radarStates.has('shot')) {
      radarStates.add('shot');
      await page.screenshot({ path: join(work, 'receiving.png') });
    }
    await page.waitForTimeout(150);
  }
  radarStates.delete('shot');
  console.log('INFO  card:', ((await page.textContent('.incoming').catch(() => '')) ?? '').replace(/\s+/g, ' ').trim());
  console.log('INFO  diag:', ((await page.textContent('.diag')) ?? '').replace(/\s+/g, ' ').trim());
  const order = ['scanning', 'signal', 'metadata', 'receiving', 'completed'];
  check('radar went through the spec states', order.every((s) => radarStates.has(s)), [...radarStates].join(' → '));
  check('file card shows the name', (await page.textContent('ab-file-preview'))?.includes('hello-phase2.txt') ?? false);
  await page.screenshot({ path: join(work, 'completed.png') });

  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.click('text=Save file')]);
  const saved = readFileSync((await download.path())!);
  check('saved file matches what was sent', Buffer.compare(saved, Buffer.from(fileBytes)) === 0, `${saved.length} B as ${download.suggestedFilename()}`);

  // ---- Broadcast
  await page.goto(base + '#/');
  await page.setInputFiles('input[type=file]', { name: 'tiny.txt', mimeType: 'text/plain', buffer: Buffer.from('hi there') });
  await page.waitForURL(/#\/broadcast/);
  const senderStates = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const st = await page.getAttribute('.state', 'data-state');
    if (st) senderStates.add(st);
    if (st === 'broadcasting-chunks' || st === 'completed') break;
    await page.waitForTimeout(100);
  }
  await page.screenshot({ path: join(work, 'broadcast.png') });
  check('broadcast announces metadata first, then chunks', senderStates.has('broadcasting-metadata') && senderStates.has('broadcasting-chunks'), [...senderStates].join(' → '));
  await page.click('text=Stop broadcast');
  await page.waitForTimeout(300);
  check('stop works', (await page.getAttribute('.state', 'data-state')) === 'cancelled');

  const big = Buffer.alloc(1024 * 1024 + 1, 1);
  await page.setInputFiles('input[type=file]', { name: 'big.bin', mimeType: 'application/octet-stream', buffer: big });
  await page.waitForTimeout(500);
  check('oversized file is refused with a message', (await page.textContent('body'))!.includes('Larger files need the high-speed mode'));

  const extra = requests.filter((u) => u !== base && u !== base + '#/' && !u.startsWith('blob:') && !u.startsWith('data:'));
  check('single file: no extra requests', extra.length === 0, extra.join(', '));
  check('no page errors', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  server.close();
}
console.log(`screenshots in ${work}`);
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
