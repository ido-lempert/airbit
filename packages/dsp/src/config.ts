/**
 * Airbit Phase 1 FSK parameters.
 *
 * All values are in Hz / seconds so the same config works whatever sample
 * rate the device's AudioContext runs at (48 kHz on most phones, 44.1 kHz
 * on some). GUESS markers flag values picked without hardware data yet.
 */
export interface FskConfig {
  /** Frequency of tone 0 (Hz). */
  baseFreq: number;
  /** Spacing between adjacent tones (Hz). */
  toneSpacing: number;
  /** Number of tones. 4 tones = 2 bits per symbol. */
  toneCount: number;
  /** Symbol duration (s). */
  symbolDuration: number;
  /** Fraction of each symbol edge ignored by the demodulator (timing slack). */
  guardFraction: number;
  /** Preamble as a tone sequence. Must not match itself at any shift. */
  preamble: readonly number[];
  /** Transmit amplitude, 0..1. */
  amplitude: number;
  /** Fade in/out at the very start and end of a transmission (s). */
  fadeDuration: number;
  /** Silence padded before and after a transmission (s). */
  padDuration: number;
  /** Max payload bytes in one frame. Length is sent as one byte. */
  maxPayload: number;
}

export const DEFAULT_FSK: FskConfig = {
  // Tones at 18375, 18750, 19125, 19500 Hz: inside 18-20 kHz with margin for
  // spectral splatter. GUESS: 375 Hz spacing tolerates Doppler and clock error.
  baseFreq: 18375,
  toneSpacing: 375,
  toneCount: 4,
  // GUESS: 20 ms symbols -> 100 bit/s raw. Long enough to survive room echo.
  symbolDuration: 0.02,
  guardFraction: 0.1,
  // 8 symbols, every tone used twice, no repeated neighbours and no
  // cyclic self-match, so noise or a shifted alignment can't fake it.
  preamble: [0, 3, 1, 2, 3, 0, 2, 1],
  amplitude: 0.8,
  fadeDuration: 0.005,
  padDuration: 0.05,
  maxPayload: 200,
};

export const BITS_PER_SYMBOL = (cfg: FskConfig): number => Math.log2(cfg.toneCount);

export const toneFrequency = (cfg: FskConfig, tone: number): number =>
  cfg.baseFreq + tone * cfg.toneSpacing;
