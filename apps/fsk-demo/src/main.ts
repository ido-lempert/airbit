import './style.css';
import { DEFAULT_FSK, airtime, toneFrequency } from '@airbit/dsp';
import { AdapterEvent, Listener, broadcast, getContext } from './audio/web-audio';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const listenBtn = $<HTMLButtonElement>('listen');
const sendBtn = $<HTMLButtonElement>('send');
const input = $<HTMLTextAreaElement>('message');
const counter = $<HTMLSpanElement>('counter');
const status = $<HTMLDivElement>('status');
const log = $<HTMLOListElement>('log');
const meters = $<HTMLDivElement>('meters');
const info = $<HTMLDivElement>('info');

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: false });

let listener: Listener | null = null;
let wakeLock: { release(): Promise<void> } | null = null;

// --- tone meters -----------------------------------------------------------
const bars: HTMLDivElement[] = [];
for (let t = 0; t < DEFAULT_FSK.toneCount; t++) {
  const row = document.createElement('div');
  row.className = 'meter';
  row.innerHTML = `<span>${(toneFrequency(DEFAULT_FSK, t) / 1000).toFixed(3)} kHz</span><div class="track"><div class="bar"></div></div>`;
  meters.appendChild(row);
  bars.push(row.querySelector('.bar') as HTMLDivElement);
}
const floorLine = document.createElement('div');
floorLine.className = 'floor';
meters.appendChild(floorLine);

function setMeters(toneDb: number[], floorDb: number): void {
  const pct = (db: number) => Math.max(0, Math.min(100, ((db + 110) / 110) * 100)); // -110..0 dB
  toneDb.forEach((db, i) => (bars[i].style.width = `${pct(db)}%`));
  floorLine.textContent = `noise floor ${floorDb.toFixed(0)} dB`;
}

// --- status / log ------------------------------------------------------------
function setStatus(text: string, kind: 'idle' | 'scan' | 'signal' | 'ok' | 'err' = 'idle'): void {
  status.textContent = text;
  status.dataset.kind = kind;
}

function addLog(text: string, kind: 'rx' | 'tx' | 'err', meta = ''): void {
  const li = document.createElement('li');
  li.className = kind;
  const time = new Date().toLocaleTimeString();
  const body = document.createElement('div');
  body.className = 'body';
  body.textContent = text; // textContent: received text is untrusted
  const m = document.createElement('div');
  m.className = 'meta';
  m.textContent = `${kind.toUpperCase()} · ${time}${meta ? ' · ' + meta : ''}`;
  li.append(body, m);
  log.prepend(li);
}

// --- listen ------------------------------------------------------------------
function onEvent(e: AdapterEvent): void {
  switch (e.type) {
    case 'ready':
      info.textContent = `Audio running at ${e.sampleRate} Hz`;
      setStatus('Scanning… (only reacts to the Airbit preamble)', 'scan');
      break;
    case 'level':
      setMeters(e.toneDb, e.floorDb);
      break;
    case 'preamble':
      setStatus(`Signal detected (${e.snrDb} dB SNR), decoding…`, 'signal');
      break;
    case 'message':
      setStatus('Message received ✓ — scanning again', 'ok');
      addLog(dec.decode(e.payload), 'rx', `${e.payload.length} B · ${e.durationSec.toFixed(2)} s · ${e.snrDb} dB SNR`);
      navigator.vibrate?.(60);
      break;
    case 'error':
      setStatus(`Signal lost (${e.reason}) — scanning again`, 'err');
      addLog(`(could not decode: ${e.reason})`, 'err', `${e.snrDb} dB SNR`);
      break;
  }
}

async function toggleListen(): Promise<void> {
  if (listener) {
    listener.stop();
    listener = null;
    listenBtn.textContent = 'Listen';
    listenBtn.classList.remove('active');
    setStatus('Idle');
    await wakeLock?.release().catch(() => {});
    wakeLock = null;
    return;
  }
  try {
    setStatus('Initializing…');
    listener = new Listener(onEvent);
    await listener.start();
    listenBtn.textContent = 'Stop';
    listenBtn.classList.add('active');
    const s = listener.trackSettings();
    if (s) {
      const flags = [`AEC ${s.echoCancellation ? 'ON ⚠' : 'off'}`, `NS ${s.noiseSuppression ? 'ON ⚠' : 'off'}`, `AGC ${s.autoGainControl ? 'ON ⚠' : 'off'}`];
      info.textContent += ` · mic: ${flags.join(', ')}`;
    }
    wakeLock = (await (navigator as any).wakeLock?.request('screen').catch(() => null)) ?? null;
  } catch (err) {
    listener?.stop();
    listener = null;
    setStatus(`Could not start microphone: ${(err as Error).message}`, 'err');
  }
}

// --- broadcast ---------------------------------------------------------------
function updateCounter(): void {
  const n = enc.encode(input.value).length;
  const over = n > DEFAULT_FSK.maxPayload;
  counter.textContent = `${n}/${DEFAULT_FSK.maxPayload} bytes · ~${airtime(Math.max(n, 1), DEFAULT_FSK).toFixed(1)} s`;
  counter.classList.toggle('over', over);
  sendBtn.disabled = n === 0 || over;
}

async function send(): Promise<void> {
  const bytes = enc.encode(input.value);
  if (bytes.length === 0 || bytes.length > DEFAULT_FSK.maxPayload) return;
  sendBtn.disabled = true;
  const prev = status.textContent;
  try {
    const tx = await broadcast(bytes);
    sendBtn.textContent = `Broadcasting… ${tx.duration.toFixed(1)} s`;
    await tx.done;
    addLog(input.value, 'tx', `${bytes.length} B · ${tx.duration.toFixed(2)} s`);
  } catch (err) {
    addLog(`(broadcast failed: ${(err as Error).message})`, 'err');
  } finally {
    sendBtn.textContent = 'Broadcast';
    updateCounter();
    if (!listener) setStatus(prev ?? 'Idle');
  }
}

listenBtn.addEventListener('click', toggleListen);
sendBtn.addEventListener('click', send);
input.addEventListener('input', updateCounter);
updateCounter();

if (!window.isSecureContext) {
  setStatus('Not a secure context: open this page over HTTPS or the microphone will be blocked.', 'err');
}
// Warm up the AudioContext on the first tap anywhere (iOS needs a gesture).
document.addEventListener('pointerdown', () => void getContext().catch(() => {}), { once: true });
