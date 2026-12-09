# Airbit v1 wire format

Status: **draft 0.1** (2026-12-08). Items marked **GUESS** are first choices that need a decision or a benchmark on real devices. Open questions are collected at the end.

## 1. Layers

```
 ┌────────────────────────────────────────────┐
 │ Transfer   metadata / chunks / end, schedule│  this package (frames.ts, session.ts)
 ├────────────────────────────────────────────┤
 │ Frame      header + body + CRC-32           │  this package (encodeFrame / decodeFrame)
 ├────────────────────────────────────────────┤
 │ Link       FEC encode → interleave          │  core/dsp (not yet written)
 ├────────────────────────────────────────────┤
 │ Modem      preamble + robust FSK or OFDM    │  core/dsp + core/audio (not yet written)
 └────────────────────────────────────────────┘
```

The frame codec only sees clean bytes. FEC, interleaving and the acoustic preamble wrap each frame below it, so the frame format does not change if the FEC or the modulation changes.

**Byte order:** all multi-byte integers are unsigned and **big-endian** (network order).
**Text:** filenames are UTF-8; MIME types are printable ASCII.

## 2. Frame

Every frame, whatever its type:

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 1 | `magic` | `0xAB`. Cheap first filter against garbage. |
| 1 | 1 | `version << 4 \| type` | version = `1`; type below. |
| 2 | 4 | `sessionId` | Random u32 picked by the sender per broadcast. |
| 6 | 2 | `bodyLength` | Bytes of body that follow. |
| 8 | n | `body` | Depends on type. |
| 8+n | 4 | `crc32` | CRC-32 (IEEE/zlib) over bytes `0 .. 8+n-1`. |

Overhead: **12 bytes** per frame.

Frame types:

| Code | Type | Sent with |
|---|---|---|
| `0x1` | METADATA | robust modulation |
| `0x2` | CHUNK | OFDM (or robust in `Robust` mode) |
| `0x3` | END | robust modulation |
| `0x4` | *reserved:* PARITY (inter-chunk erasure coding) | |
| `0x5` | *reserved:* ACK/NACK (bidirectional mode) | |

Decoder check order: magic, length, CRC, version, type, body. Only frames with a valid CRC reach field validation, and the decoder never throws on hostile input; it returns a reason code.

The product spec's separate "session header" (version, session ID, transfer mode) is folded in: version and session ID ride in every frame header, and the transfer mode is in METADATA. **GUESS:** this saves a whole robust-mode frame per cycle, which matters for the 3-second discovery target.

## 3. METADATA body

| Offset | Size | Field | Rules |
|---|---|---|---|
| 0 | 1 | `flags` | Bit 0 = encrypted (reserved for private mode). All bits must be 0 in v1. |
| 1 | 1 | `mode` | `0` Robust (chunks also FSK), `1` OFDM. |
| 2 | 1 | `profile` | OFDM only: high nibble subcarriers (`0`=16, `1`=32, `2`=64), low nibble modulation (`0`=BPSK, `1`=QPSK, `2`=16-QAM). Must be `0` in Robust mode. |
| 3 | 1 | `fec` | `0` none, `1` convolutional K=7 r=1/2, `2` same punctured to r=2/3, `3` Reed-Solomon (255,223). Applies to CHUNK frames; METADATA/END always use scheme `1`. |
| 4 | 4 | `fileSize` | Bytes. ≤ `maxFileSize`. |
| 8 | 2 | `chunkSize` | 64 .. 4096. Default 1024. |
| 10 | 2 | `totalChunks` | Must equal `ceil(fileSize / chunkSize)`. |
| 12 | 32 | `sha256` | SHA-256 of the whole file. |
| 44 | 1 | `mimeLength` | 0 .. 64 |
| 45 | m | `mimeType` | Printable ASCII. Receiver sanitizes; anything odd becomes `application/octet-stream`. |
| 45+m | 1 | `nameLength` | 1 .. 128 |
| 46+m | k | `name` | UTF-8, strictly decoded. Receiver sanitizes before display or save. |

Size: 46 + m + k bytes. The spec's example (`presentation.zip`, `application/zip`) is **89 bytes** on the wire including header and CRC.

Receivers validate all of this **before** allocating storage for the file.

## 4. CHUNK body

| Offset | Size | Field |
|---|---|---|
| 0 | 2 | `index` (0-based) |
| 2 | n | `payload`, 1 .. 4096 bytes |

Payload length is `bodyLength − 2`, so there is no separate length field. Every chunk is exactly `chunkSize` bytes except the last, which carries the remainder; receivers reject any other length. Chunks may arrive in any order; a repeated index is reported as a duplicate and ignored.

Overhead at 1 KiB chunks: 14 bytes (1.4 %).

## 5. END body

| Offset | Size | Field |
|---|---|---|
| 0 | 2 | `totalChunks` (must match METADATA) |
| 2 | 1 | `reason`: `0` complete, `1` cancelled by sender |

END tells the receiver the sender has finished its pass. Final integrity is the SHA-256 check over the assembled file against `sha256` from METADATA.

## 6. Limits

| Limit | v1 value | Why |
|---|---|---|
| Max file size | **16 MiB** (GUESS) | See throughput note in §9; anything bigger takes many hours. |
| Max chunks | 65 535 | `index` is u16. |
| Chunk size | 64 .. 4096, default 1024 | Spec default; 4096 cap keeps a lost frame cheap. |
| Filename | **128 UTF-8 bytes** (GUESS) | Wire field allows 255; kept shorter so metadata stays fast in robust mode. |
| MIME type | 64 ASCII bytes | |

Limits are a `ProtocolLimits` object, so the receiver can tighten them.

## 7. Broadcast sequence

```
[preamble] METADATA ×3
           CHUNK 0 … CHUNK 15   METADATA
           CHUNK 16 … CHUNK 31  METADATA
           …
           CHUNK n-1
           END ×3
```

- **GUESS:** 3 leading METADATA frames, one more every 16 chunks so a receiver that opens Listen late can join, and 3 END frames.
- At ~125 B/s (§9) 16 KiB of chunks is ~2 minutes, so a late joiner waits up to that long. Repeating every 4 chunks would cut it to ~30 s at about 2 % extra airtime. To tune once we have real throughput numbers.
- v1 makes **one pass**. A receiver that misses chunks reports them as missing. See open question 3 for looping (carousel).

## 8. FEC, interleaving and the preamble (below the frame codec)

These are defined here so the frame codec's interface is fixed; their code belongs in `core/dsp`.

**Transmit path per frame:**
1. `encodeFrame()` → bytes with CRC-32.
2. Pad to a whole FEC block, FEC encode (convolutional K=7 r=1/2, generators 171/133 octal, **GUESS** default; Viterbi decoder).
3. Block interleave the coded bits (rows × columns sized to one OFDM symbol's bits × ~8 symbols, **GUESS**) so a burst of noise lands as scattered single-bit errors the Viterbi decoder can fix.
4. Modulate and prepend a preamble.

**Receive path:** detect preamble → demodulate → de-interleave → Viterbi → `decodeFrame()`. If the CRC fails, the frame is dropped; it is never "repaired" at this layer.

**Preamble (GUESS):** a linear up-chirp 18.0 → 19.8 kHz, ~40 ms, followed by a short fixed sync pattern. The receiver runs a matched filter and only reacts above a correlation threshold, which is how the radar ignores ordinary noise. OFDM bursts add a Schmidl-Cox training symbol for timing and channel estimation.

**Across frames (future):** frame type `0x4` PARITY is reserved for XOR or Reed-Solomon parity over groups of chunks, so a receiver can rebuild a lost chunk without a second pass.

## 8b. Robust mode as implemented in Phase 2

The preamble chirp above is still a plan. Phase 2 ships the Phase 1 4-FSK link instead: 8-symbol tone preamble, then the v1 frame bytes, no FEC yet (`fec = 0`). The link finds the frame length from the header (`frameLengthFromPrefix`, max 255 bytes on this link) and relies on the frame's CRC-32. Robust-mode transfers use 64-byte chunks, files up to 1 MiB (about a day on air at ~10 B/s), metadata ×2 up front then every 4 chunks, END ×2. A METADATA frame is ~90 bytes, so ~7.5 s on air; the 3-second discovery target needs a faster robust mode (see question 6).

## 9. Throughput reality check (please read)

The 18–20 kHz band is 2 kHz wide. A rough estimate for OFDM in it:

- 16 data subcarriers, QPSK, 25 % cyclic prefix → about 2.4 kbit/s raw.
- After rate-1/2 FEC, pilots and preambles → about **1 kbit/s ≈ 125 bytes/s**.
- Using 32 or 64 subcarriers in the same 2 kHz does **not** raise this: each subcarrier gets narrower and each symbol longer. More subcarriers buy multipath robustness, not speed.
- 16-QAM roughly doubles it, if the SNR allows.

At that rate a **1 MB file takes about 2 hours** (about 1 hour with 16-QAM). Robust-mode metadata (89 bytes, ×2 for FEC) needs ~500 bit/s FSK to be found within the 3-second target.

These are estimates, not measurements, but they suggest the MVP's 1 MB test should be revisited (see question 1).

## 10. Open questions

1. **MVP file size vs. band.** 1 MB at 18–20 kHz is likely ~1–2 hours. Options: test with 64 KB first, widen the band to 16–20 kHz (faster, but some people hear 16–17 kHz), or accept long transfers.
2. **Max file size:** is 16 MiB right, or should v1 cap lower (e.g. 1 MiB) to match what is practical?
3. **One pass or carousel?** Should the sender loop chunks until Stop, so a receiver can fill gaps without a back channel? This is the usual fix for one-way broadcast.
4. **Session ID size:** 4 bytes here; the spec example shows 3. 2 bytes would save 2 bytes per frame with a 1-in-65 536 collision chance.
5. **SHA-256 placement:** it makes METADATA 32 bytes longer (~0.5 s in robust mode). It could move to END if discovery time is tight, at the cost of receivers who miss every END.
6. **Discovery time:** at 100 bit/s a METADATA frame takes ~7.5 s, more than the 3 s target. The radar shows "Signal detected" within ~0.25 s, but the file card needs the whole frame. Options: a faster robust mode (e.g. 10 ms symbols, 8 tones), a short DISCOVERY frame with just name and size, or dropping SHA-256 from METADATA.
