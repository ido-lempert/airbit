import { decodeFrame, encodeFrame, frameLengthFromHeader } from './frame';

/**
 * How the FSK link finds frame boundaries after a preamble. The receiver
 * reads bytes one at a time and asks `frameLength` how long the frame is.
 * This keeps the DSP independent of any particular wire format: Phase 1
 * uses a 1-byte length + CRC-16, Phase 2 plugs in the Airbit v1 header.
 */
export interface LinkFraming {
  /** Largest frame (bytes after the preamble) the receiver will read. */
  maxFrameBytes: number;
  /**
   * Given the bytes received so far (at least 1), return the total frame
   * length, 0 if more bytes are needed to tell, or -1 if this cannot be a
   * valid frame (the receiver then drops it and resumes scanning).
   */
  frameLength(prefix: Uint8Array): number;
  /** Payload of a complete frame, or null if its check fails. */
  unwrap(frame: Uint8Array): Uint8Array | null;
  /** Wraps a payload for transmission. */
  wrap(payload: Uint8Array): Uint8Array;
}

/** Phase 1 framing: [len (1) | payload | CRC-16]. */
export function phase1Framing(maxPayload: number): LinkFraming {
  return {
    maxFrameBytes: maxPayload + 3,
    frameLength: (p) => frameLengthFromHeader(p[0] ?? 0, maxPayload) ?? -1,
    unwrap: decodeFrame,
    wrap: (payload) => encodeFrame(payload, maxPayload),
  };
}

/**
 * Self-delimiting framing: the frames carry their own length and integrity
 * check (for example Airbit v1 frames with CRC-32), so the link adds nothing
 * and passes complete frames up untouched.
 */
export function selfDelimitedFraming(
  frameLength: (prefix: Uint8Array) => number,
  maxFrameBytes: number,
): LinkFraming {
  return {
    maxFrameBytes,
    frameLength,
    unwrap: (f) => f,
    wrap: (f) => {
      if (f.length > maxFrameBytes) throw new RangeError(`frame is ${f.length} bytes, max ${maxFrameBytes}`);
      return f;
    },
  };
}
