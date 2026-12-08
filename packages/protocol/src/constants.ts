/**
 * Airbit v1 wire constants. Values marked GUESS are first-version choices
 * that should be revisited after real-device benchmarks.
 */

/** First byte of every frame. Lets the decoder discard garbage cheaply. */
export const MAGIC = 0xab;

/** Wire format version, carried in the high nibble of byte 1. */
export const PROTOCOL_VERSION = 1;

/** magic(1) + version/type(1) + sessionId(4) + bodyLength(2) */
export const HEADER_SIZE = 8;
/** CRC-32 trailer over header + body. */
export const CRC_SIZE = 4;
export const FRAME_OVERHEAD = HEADER_SIZE + CRC_SIZE;

export const FrameType = {
  Metadata: 0x1,
  Chunk: 0x2,
  End: 0x3,
  // 0x4 reserved: PARITY (inter-chunk erasure coding, future)
  // 0x5 reserved: ACK/NACK (bidirectional mode, future)
} as const;
export type FrameTypeCode = (typeof FrameType)[keyof typeof FrameType];

/** How file chunks are modulated. Metadata and End frames always use robust mode. */
export const TransferMode = {
  /** Chunks are sent with the same robust modulation as metadata (slow, PoC). */
  Robust: 0x0,
  /** Chunks are sent with OFDM; see `profile` for subcarriers/modulation. */
  Ofdm: 0x1,
} as const;
export type TransferModeCode = (typeof TransferMode)[keyof typeof TransferMode];

/** OFDM profile byte: high nibble = subcarrier count code, low nibble = modulation code. */
export const Subcarriers = { S16: 0x0, S32: 0x1, S64: 0x2 } as const;
export const Modulation = { BPSK: 0x0, QPSK: 0x1, QAM16: 0x2 } as const;

/** Forward error correction scheme applied by the link layer below the frame codec. */
export const FecScheme = {
  None: 0x0,
  /** Convolutional, K=7, rate 1/2 (generators 171/133 octal), Viterbi decode. GUESS default. */
  ConvK7R12: 0x1,
  /** Same code punctured to rate 2/3. */
  ConvK7R23: 0x2,
  /** Reed-Solomon (255,223) over GF(2^8). */
  RS255_223: 0x3,
} as const;
export type FecSchemeCode = (typeof FecScheme)[keyof typeof FecScheme];

/** Metadata flags. All bits not listed are reserved and MUST be zero in v1. */
export const MetadataFlag = {
  /** Reserved for the future private-transfer mode. v1 receivers reject it. */
  Encrypted: 0x01,
} as const;
export const KNOWN_METADATA_FLAGS = 0x00; // v1 accepts no flags yet

export const EndReason = {
  Complete: 0x0,
  Cancelled: 0x1,
} as const;
export type EndReasonCode = (typeof EndReason)[keyof typeof EndReason];

export const SHA256_SIZE = 32;

export interface ProtocolLimits {
  /** Largest file a receiver will accept. GUESS: 16 MiB. */
  maxFileSize: number;
  minChunkSize: number;
  maxChunkSize: number;
  /** Chunk index is u16, so at most 65 535 chunks. */
  maxTotalChunks: number;
  /** Filename limit in UTF-8 bytes. GUESS: 128. */
  maxNameBytes: number;
  /** MIME type limit in ASCII bytes. */
  maxMimeBytes: number;
}

export const DEFAULT_LIMITS: Readonly<ProtocolLimits> = Object.freeze({
  maxFileSize: 16 * 1024 * 1024,
  minChunkSize: 64,
  maxChunkSize: 4096,
  maxTotalChunks: 0xffff,
  maxNameBytes: 128,
  maxMimeBytes: 64,
});

export const DEFAULT_CHUNK_SIZE = 1024;
