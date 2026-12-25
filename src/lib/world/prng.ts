const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const GOLDEN_MIX = 0x9e3779b9;
const UINT32_SCALE = 4294967296;

function fmix32(h: number): number {
  let x = h >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

function hashString(str: string): number {
  let h = FNV_OFFSET_BASIS;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME) >>> 0;
  }
  return fmix32(h) >>> 0;
}

/**
 * Deterministic 32-bit unsigned seed hash for numbers and strings.
 * Handles negative, zero, -0, max signed int32, and non-finite inputs cleanly.
 */
export function hashSeed(input: string | number): number {
  if (typeof input === "string") {
    return hashString(input);
  }
  if (!Number.isFinite(input)) {
    return hashString("non-finite");
  }
  const normalized = Object.is(input, -0) ? 0 : input;
  if (
    Number.isInteger(normalized) &&
    normalized >= -2147483648 &&
    normalized <= 4294967295
  ) {
    return fmix32((normalized >>> 0) ^ GOLDEN_MIX) >>> 0;
  }
  return hashString(String(normalized));
}

/**
 * Derives a deterministic 32-bit unsigned sub-seed from a base seed and domain parts.
 */
export function deriveSeed(
  baseSeed: number,
  ...parts: Array<string | number>
): number {
  let h = hashSeed(baseSeed);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part !== undefined) {
      h = fmix32((h ^ hashSeed(part)) + GOLDEN_MIX) >>> 0;
    }
  }
  return h >>> 0;
}

/**
 * Deterministic 32-bit Mulberry32 PRNG returning floats strictly in [0, 1).
 */
export function mulberry32(seed: number): () => number {
  let state = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : GOLDEN_MIX;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / UINT32_SCALE;
  };
}

/**
 * Maps a PRNG draw in [0, 1) linearly into [min, max).
 */
export function randomRange(
  rng: () => number,
  min: number,
  max: number
): number {
  return min + rng() * (max - min);
}
