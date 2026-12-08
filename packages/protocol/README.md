# @airbit/protocol

Framework-free TypeScript for the Airbit v1 wire format. See [SPEC.md](SPEC.md).

- `encodeFrame` / `decodeFrame`: METADATA, CHUNK and END frames with CRC-32. The decoder never throws on bad input.
- `createMetadata`, `readChunk`, `endFrame`, `broadcastSchedule`: sender side; files are read chunk by chunk.
- `ReceiveSession`: out-of-order and duplicate-safe reassembly, missing-chunk list, SHA-256 check.
- `sanitizeFilename`, `sanitizeMimeType`: for untrusted received metadata.

```
npm install
npm test        # vitest
npm run typecheck
```

No dependencies at runtime. Uses `crypto.getRandomValues`, `crypto.subtle` and `Blob`, which exist in browsers, workers and Node 20+.
