import { DEFAULT_FSK, type FskConfig, frameAirtime, selfDelimitedFraming, type LinkFraming } from '@airbit/dsp';
import type { ScheduleOptions } from '@airbit/protocol';
import { frameLengthFromPrefix } from '@airbit/protocol/link';

/**
 * Robust mode: Airbit v1 frames sent over the Phase 1 4-FSK link
 * (100 bit/s raw). Used for discovery and metadata, and in Phase 2 also
 * for the file chunks of small files until OFDM lands in Phase 3.
 */

/** Largest frame the FSK link will carry (metadata tops out at 250 bytes). */
export const ROBUST_MAX_FRAME = 255;

/**
 * Chunk size for robust-mode transfers. GUESS: 64 B keeps each chunk frame
 * around 6.5 s on air, short enough that clock drift and a single bad
 * symbol cost little, at ~82% payload efficiency.
 */
export const ROBUST_CHUNK_SIZE = 64;

/** Phase 2 cap on robust-mode files: ~4 KB is roughly 7 minutes on air. */
export const ROBUST_MAX_FILE = 4096;

/** GUESS: metadata twice up front, again every 4 chunks for late joiners, END twice. */
export const ROBUST_SCHEDULE: Required<ScheduleOptions> = {
  leadMetadata: 2,
  metadataEvery: 4,
  trailingEnd: 2,
};

/** Link framing that lets the FSK receiver delimit Airbit v1 frames and reject noise early. */
export function airbitFraming(maxFrameBytes = ROBUST_MAX_FRAME): LinkFraming {
  return selfDelimitedFraming((p) => frameLengthFromPrefix(p, maxFrameBytes), maxFrameBytes);
}

export function robustAirtime(frameBytes: number, cfg: FskConfig = DEFAULT_FSK): number {
  return frameAirtime(frameBytes, cfg);
}
