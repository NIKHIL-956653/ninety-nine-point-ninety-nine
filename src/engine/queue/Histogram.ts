/**
 * Percentiles without sorting (blueprint 2.1): a 64-bucket log histogram from 1 ms to 16,384 ms,
 * weighted in request units. Each bucket also keeps the sum and sum of squares of its samples, so a
 * percentile is interpolated across the range the samples really occupy, not the whole bucket.
 */

export const BUCKETS = 64;
const LOG2_SPAN = 14; // buckets span 2^0 .. 2^14 ms
/** Weights at or below this are float residue from the window's running sum, not data. */
const EMPTY = 1e-9;
export const WINDOW_TICKS = 100; // default window: 5 sim-seconds
const [COUNT, SUM, SQUARES] = [0, BUCKETS, 2 * BUCKETS];

/** idx = floor(63 · log2(T) / 14), clamped to the table. */
export const bucketIndex = (ms: number): number =>
  ms > 1 ? Math.min(BUCKETS - 1, Math.floor(((BUCKETS - 1) * Math.log2(ms)) / LOG2_SPAN)) : 0;

export const bucketLowerMs = (index: number): number => 2 ** ((LOG2_SPAN * index) / (BUCKETS - 1));
export const bucketUpperMs = (index: number): number => bucketLowerMs(index + 1);

export class Histogram {
  /** Per bucket: weight, Σ weight·ms, Σ weight·ms², laid end to end. */
  private readonly data = new Float64Array(3 * BUCKETS);
  /** Total weight recorded, in request units. */
  total = 0;
  /** The slowest sample seen. No percentile is ever reported above it. */
  maxMs = 0;

  add(ms: number, weight = 1): void {
    const index = bucketIndex(ms);
    this.data[COUNT + index] = (this.data[COUNT + index] ?? 0) + weight;
    this.data[SUM + index] = (this.data[SUM + index] ?? 0) + weight * ms;
    this.data[SQUARES + index] = (this.data[SQUARES + index] ?? 0) + weight * ms * ms;
    this.total += weight;
    if (ms > this.maxMs) this.maxMs = ms;
  }

  get empty(): boolean { return this.total <= EMPTY; }

  /** The plain average: the number level 8.2 shows lying. */
  get meanMs(): number {
    return this.empty ? 0 : this.data.subarray(SUM, SQUARES).reduce((sum, value) => sum + value, 0) / this.total;
  }

  /**
   * p(q): finds the bucket where cumulative weight reaches q · total, then interpolates linearly
   * inside it over mean ± √3·σ of that bucket's own samples (a uniform fit). Identical samples
   * come back exact; the answer never leaves the bucket. 0 when empty.
   */
  percentile(q: number): number {
    if (this.empty) return 0;
    const target = Math.max(q * this.total, EMPTY);
    let reached = 0;
    let below = 0;
    let index = 0;
    for (let i = 0; i < BUCKETS && reached < target; i++) {
      const weight = this.data[COUNT + i] ?? 0;
      if (weight <= EMPTY) continue;
      below = reached;
      reached += weight;
      index = i;
    }
    const weight = this.data[COUNT + index] ?? 0;
    const mean = (this.data[SUM + index] ?? 0) / weight;
    const spread = Math.sqrt(3 * Math.max(0, (this.data[SQUARES + index] ?? 0) / weight - mean * mean));
    const fraction = Math.min(1, Math.max(0, (target - below) / weight));
    const lower = index === 0 ? 0 : bucketLowerMs(index);
    const upper = index === BUCKETS - 1 ? Infinity : bucketUpperMs(index); // the end buckets also hold what fell off the table
    return Math.min(upper, this.maxMs, Math.max(lower, mean + (2 * fraction - 1) * spread));
  }

  /** Adds another histogram into this one, or takes it back out with sign = -1. */
  merge(other: Histogram, sign: 1 | -1 = 1): void {
    for (let i = 0; i < this.data.length; i++) this.data[i] = Math.max(0, (this.data[i] ?? 0) + sign * (other.data[i] ?? 0));
    this.total = Math.max(0, this.total + sign * other.total);
    if (sign > 0) this.maxMs = Math.max(this.maxMs, other.maxMs); // taking samples out cannot lower it: see WindowedHistogram
  }

  clear(): void {
    this.data.fill(0);
    this.total = this.maxMs = 0;
  }
}

/** A sliding window as a ring of per-tick histograms. The sum is kept incrementally: adding a sample and retiring the oldest tick are both O(buckets). */
export class WindowedHistogram {
  private readonly ring: Histogram[];
  private readonly sum = new Histogram();
  private cursor = 0;

  constructor(ticks = WINDOW_TICKS) {
    this.ring = Array.from({ length: ticks }, () => new Histogram());
  }

  /** Records into the current tick. */
  add(ms: number, weight = 1): void {
    this.ring[this.cursor]?.add(ms, weight);
    this.sum.add(ms, weight);
  }

  /** Call once per tick, after recording: opens the next slot and retires the tick that falls out of the window. */
  advance(): void {
    this.cursor = (this.cursor + 1) % this.ring.length;
    const oldest = this.ring[this.cursor];
    if (!oldest) return;
    this.sum.merge(oldest, -1);
    oldest.clear();
    // Once per revolution, rebuild the sum from the ring so subtraction residue cannot accumulate.
    if (this.cursor !== 0) return;
    this.sum.clear();
    for (const slot of this.ring) this.sum.merge(slot);
  }

  get total(): number { return this.sum.empty ? 0 : this.sum.total; }
  get meanMs(): number { return this.sum.meanMs; }
  /** Capped at the slowest sample still inside the window, which only the ring knows. */
  percentile(q: number): number { return Math.min(this.sum.percentile(q), Math.max(...this.ring.map((slot) => slot.maxMs))); }
}
