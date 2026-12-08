import { describe, expect, it } from 'vitest';
import {
  broadcastSchedule,
  createMetadata,
  decodeFrame,
  encodeFrame,
  endFrame,
  readChunk,
  ReceiveSession,
  type Frame,
} from '../src/index.js';

function makeFile(size: number, name = 'data.bin', type = 'application/octet-stream') {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return { file: Object.assign(new Blob([bytes], { type }), { name }), bytes };
}

function decodeOk(b: Uint8Array): Frame {
  const r = decodeFrame(b);
  if (!r.ok) throw new Error(r.message);
  return r.frame;
}

describe('end-to-end over the wire format', () => {
  it('transfers a file with shuffled, duplicated and initially missing chunks', async () => {
    const { file, bytes } = makeFile(10_000);
    const meta = await createMetadata(file, { chunkSize: 1024 });
    expect(meta.totalChunks).toBe(10);

    const wire: Uint8Array[] = [];
    for (let i = 0; i < meta.totalChunks; i++) wire.push(encodeFrame(await readChunk(file, meta, i)));

    const rx = new ReceiveSession(decodeOk(encodeFrame(meta)) as never);
    const order = [9, 3, 3, 0, 5, 1, 8, 2, 7, 6]; // 4 missing, 3 duplicated
    const results = order.map((i) => rx.accept(decodeOk(wire[i]!) as never));
    expect(results.filter((r) => r === 'duplicate')).toHaveLength(1);
    expect(rx.missing()).toEqual([4]);
    expect(await rx.assemble()).toBeNull();

    rx.accept(decodeOk(wire[4]!) as never);
    expect(rx.isComplete).toBe(true);
    expect(rx.receivedBytes).toBe(10_000);
    expect(rx.acceptEnd(decodeOk(encodeFrame(endFrame(meta))) as never)).toBe(true);
    expect(await rx.assemble()).toEqual(bytes);
  });

  it('fails verification if a chunk was altered after CRC (e.g. sender bug)', async () => {
    const { file } = makeFile(3000);
    const meta = await createMetadata(file);
    const rx = new ReceiveSession(meta);
    for (let i = 0; i < meta.totalChunks; i++) {
      const c = await readChunk(file, meta, i);
      if (i === 1) c.payload[0]! ^= 0xff;
      rx.accept(c);
    }
    expect(rx.isComplete).toBe(true);
    expect(await rx.assemble()).toBeNull();
  });

  it('rejects chunks from another session, out of range, or with the wrong length', async () => {
    const { file } = makeFile(2500);
    const meta = await createMetadata(file, { chunkSize: 1024 });
    const rx = new ReceiveSession(meta);
    const p = (n: number) => new Uint8Array(n);
    expect(rx.accept({ type: 'chunk', sessionId: meta.sessionId + 1, index: 0, payload: p(1024) })).toBe('wrong-session');
    expect(rx.accept({ type: 'chunk', sessionId: meta.sessionId, index: 3, payload: p(1024) })).toBe('out-of-range');
    expect(rx.accept({ type: 'chunk', sessionId: meta.sessionId, index: 0, payload: p(1000) })).toBe('bad-length');
    expect(rx.accept({ type: 'chunk', sessionId: meta.sessionId, index: 2, payload: p(452) })).toBe('new');
  });

  it('sanitizes the sender MIME type and refuses files over the limit', async () => {
    const { file } = makeFile(10, 'a.txt', 'Text/Plain; charset=utf-8');
    expect((await createMetadata(file)).mimeType).toBe('text/plain');
    const big = Object.assign(new Blob([new Uint8Array(17 * 1024 * 1024)]), { name: 'big.bin' });
    await expect(createMetadata(big)).rejects.toThrow(/too large/);
  });
});

describe('broadcastSchedule', () => {
  it('sends metadata first, repeats it, and ends with End frames', () => {
    const s = [...broadcastSchedule(40, { leadMetadata: 3, metadataEvery: 16, trailingEnd: 2 })];
    expect(s.slice(0, 4)).toEqual([{ kind: 'metadata' }, { kind: 'metadata' }, { kind: 'metadata' }, { kind: 'chunk', index: 0 }]);
    expect(s.filter((x) => x.kind === 'metadata')).toHaveLength(5);
    expect(s.filter((x) => x.kind === 'chunk')).toHaveLength(40);
    expect(s.slice(-2)).toEqual([{ kind: 'end' }, { kind: 'end' }]);
    const i16 = s.findIndex((x) => x.kind === 'chunk' && x.index === 16);
    expect(s[i16 - 1]).toEqual({ kind: 'metadata' });
  });
});
