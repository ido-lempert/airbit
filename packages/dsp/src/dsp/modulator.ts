import { BITS_PER_SYMBOL, FskConfig, toneFrequency } from '../config';
import { bytesToSymbols, encodeFrame } from '../protocol/frame';

/**
 * Builds the full transmit waveform for one message:
 * silence, preamble, frame symbols, silence.
 *
 * Continuous-phase FSK (phase carries across symbol changes) plus a short
 * fade at both ends, so the switch between tones does not click audibly.
 */
export function modulateMessage(payload: Uint8Array, cfg: FskConfig, sampleRate: number): Float32Array {
  return modulateFrame(encodeFrame(payload, cfg.maxPayload), cfg, sampleRate);
}

/** Preamble + already-framed bytes (see LinkFraming.wrap). */
export function modulateFrame(frame: Uint8Array, cfg: FskConfig, sampleRate: number): Float32Array {
  const symbols = [...cfg.preamble, ...bytesToSymbols(frame, BITS_PER_SYMBOL(cfg))];
  return modulateSymbols(symbols, cfg, sampleRate);
}

export function modulateSymbols(symbols: readonly number[], cfg: FskConfig, sampleRate: number): Float32Array {
  const symLen = cfg.symbolDuration * sampleRate; // may be fractional (44.1 kHz)
  const pad = Math.round(cfg.padDuration * sampleRate);
  const body = Math.round(symbols.length * symLen);
  const out = new Float32Array(pad + body + pad);
  const fade = Math.max(1, Math.round(cfg.fadeDuration * sampleRate));

  let phase = 0;
  for (let i = 0; i < body; i++) {
    const sym = symbols[Math.min(symbols.length - 1, Math.floor(i / symLen))];
    phase += (2 * Math.PI * toneFrequency(cfg, sym)) / sampleRate;
    if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
    let env = 1;
    if (i < fade) env = 0.5 - 0.5 * Math.cos((Math.PI * i) / fade);
    else if (i >= body - fade) env = 0.5 - 0.5 * Math.cos((Math.PI * (body - 1 - i)) / fade);
    out[pad + i] = cfg.amplitude * env * Math.sin(phase);
  }
  return out;
}

/** Transmission time in seconds for a payload of n bytes (no padding). */
export function airtime(payloadBytes: number, cfg: FskConfig): number {
  const symbols = cfg.preamble.length + ((payloadBytes + 3) * 8) / BITS_PER_SYMBOL(cfg);
  return symbols * cfg.symbolDuration;
}

/** Airtime in seconds of an already-framed byte string, including the preamble and padding. */
export function frameAirtime(frameBytes: number, cfg: FskConfig): number {
  return (cfg.preamble.length + (frameBytes * 8) / BITS_PER_SYMBOL(cfg)) * cfg.symbolDuration + 2 * cfg.padDuration;
}
