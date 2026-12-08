/**
 * Goertzel power at an arbitrary frequency over a window of a ring buffer.
 * Normalised so a full-window sine of amplitude A gives about A^2.
 * (exact scale doesn't matter: we only compare powers with each other).
 */
export function goertzelPower(
  ring: Float32Array,
  mask: number,
  start: number,
  length: number,
  freq: number,
  sampleRate: number,
): number {
  const w = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < length; i++) {
    const s0 = ring[(start + i) & mask] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  // Normalise by window length so different windows are comparable.
  return (4 * power) / (length * length);
}
