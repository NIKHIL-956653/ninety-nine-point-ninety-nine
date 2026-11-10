/**
 * Deterministic randomness (blueprint 2.1). One Rng per run, seeded from `levelId + attempt`.
 * Every stochastic choice draws from it in a fixed order, so the same seed replays tick for tick.
 */

/** FNV-1a: folds a string seed into 32 bits. */
export function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export class Rng {
  /** Raw 32-bit state. Read it for a snapshot, assign it to resume a replay checkpoint. */
  state: number;

  constructor(seed: number | string) {
    this.state = (typeof seed === 'string' ? hashSeed(seed) : seed) >>> 0;
  }

  /** mulberry32: uniform float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform float in [min, max). */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Uniform integer in [0, n). */
  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  /** Stochastic rounding, floor(x + u): unbiased for any x. Used for w · errorRate on weighted particles. */
  round(x: number): number {
    return Math.floor(x + this.next());
  }

  /** Zipf rank in 1..K, from a table built by zipfCdf(). */
  zipf(cdf: Float64Array): number {
    return sampleRank(cdf, this.next());
  }
}

/** Cumulative Zipf over ranks 1..K: P(r) = r^-s / H(K, s). Build once per dataset. */
export function zipfCdf(keys: number, s = 1): Float64Array {
  let harmonic = 0;
  for (let r = 1; r <= keys; r++) harmonic += r ** -s;
  const cdf = new Float64Array(keys);
  let cumulative = 0;
  for (let r = 1; r <= keys; r++) cdf[r - 1] = cumulative += r ** -s / harmonic;
  if (keys > 0) cdf[keys - 1] = 1; // close the table exactly despite float drift
  return cdf;
}

/** Rank in 1..K for a uniform draw u in [0, 1): first CDF entry above u, by binary search. */
export function sampleRank(cdf: Float64Array, u: number): number {
  let lo = 0;
  let hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((cdf[mid] ?? 1) > u) hi = mid;
    else lo = mid + 1;
  }
  return lo + 1;
}
