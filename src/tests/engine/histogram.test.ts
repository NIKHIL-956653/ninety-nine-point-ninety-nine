import { describe, expect, it } from 'vitest';
import { Rng } from '../../engine/core/Rng';
import { BUCKETS, Histogram, WINDOW_TICKS, WindowedHistogram, bucketIndex, bucketLowerMs, bucketUpperMs } from '../../engine/queue/Histogram';

/** The value a sort would report: the smallest sample with at least q of the data at or below it. */
const exactPercentile = (sorted: number[], q: number): number => sorted[Math.ceil(q * sorted.length) - 1] ?? NaN;

/** Log-uniform latencies across the whole table, 1 ms to 16 s. */
const sampleMs = (rng: Rng): number => 2 ** rng.range(0, 14);

const filled = (...samples: [ms: number, weight: number][]): Histogram => {
  const histogram = new Histogram();
  for (const [ms, weight] of samples) histogram.add(ms, weight);
  return histogram;
};

describe('log buckets', () => {
  it('idx = floor(63 * log2(T) / 14), clamped to 64 buckets from 1 ms to 16,384 ms', () => {
    expect(bucketIndex(1)).toBe(0);
    expect(bucketIndex(100)).toBe(Math.floor((63 * Math.log2(100)) / 14));
    expect(bucketIndex(16_384)).toBe(BUCKETS - 1);
    expect(bucketIndex(0)).toBe(0);
    expect(bucketIndex(0.2)).toBe(0);
    expect(bucketIndex(1e9)).toBe(BUCKETS - 1);
    expect(bucketLowerMs(0)).toBe(1);
    expect(bucketLowerMs(BUCKETS - 1)).toBeCloseTo(16_384, 6);
  });

  it('every latency sits inside the bounds of its own bucket', () => {
    const rng = new Rng('bounds');
    let inside = 0;
    for (let i = 0; i < 5_000; i++) {
      const ms = sampleMs(rng);
      const index = bucketIndex(ms);
      if (ms >= bucketLowerMs(index) * (1 - 1e-12) && ms < bucketUpperMs(index) * (1 + 1e-12)) inside++;
    }
    expect(inside).toBe(5_000);
  });
});

describe('Histogram', () => {
  it('is empty until fed', () => {
    const histogram = new Histogram();
    expect(histogram.empty).toBe(true);
    expect(histogram.percentile(0.99)).toBe(0);
    expect(histogram.meanMs).toBe(0);
  });

  it('a steady 95 ms reads as 95 ms, so it does not breach a 100 ms SLA', () => {
    const steady = filled([95, 5_000]);
    for (const q of [0.5, 0.95, 0.99, 1]) expect(steady.percentile(q)).toBeCloseTo(95, 4);
    expect(bucketUpperMs(bucketIndex(95))).toBeGreaterThan(100); // what the bucket's top edge used to report
  });

  it('interpolates inside a bucket across the range its samples occupy', () => {
    const twoClusters = filled([90, 50], [100, 50]); // same bucket, mean 95, sd 5
    expect(bucketIndex(90)).toBe(bucketIndex(100));
    expect(twoClusters.percentile(0.5)).toBeCloseTo(95, 6);
    expect(twoClusters.percentile(0.75)).toBeGreaterThan(95);
    expect(twoClusters.percentile(0.75)).toBeLessThan(100);
    expect(twoClusters.percentile(0.99)).toBe(100); // never above the slowest real sample
    expect(twoClusters.percentile(0.01)).toBeGreaterThanOrEqual(bucketLowerMs(bucketIndex(90)));
    expect(twoClusters.percentile(0.01)).toBeLessThan(90);
  });

  it('stays in the right bucket and within 2% of a full sort on smooth data', () => {
    const rng = new Rng('percentiles');
    const histogram = new Histogram();
    const samples: number[] = [];
    for (let i = 0; i < 50_000; i++) {
      const ms = sampleMs(rng);
      samples.push(ms);
      histogram.add(ms);
    }
    samples.sort((a, b) => a - b);

    for (const q of [0.5, 0.9, 0.95, 0.99, 0.999]) {
      const exact = exactPercentile(samples, q);
      const reported = histogram.percentile(q);
      expect(reported).toBeGreaterThanOrEqual(bucketLowerMs(bucketIndex(exact)));
      expect(reported).toBeLessThanOrEqual(bucketUpperMs(bucketIndex(exact)));
      expect(Math.abs(reported - exact) / exact).toBeLessThan(0.02);
    }
  });

  it('weights count in request units: one orb of 99 outweighs one orb of 1', () => {
    const histogram = filled([10, 99], [1_000, 1]);
    expect(histogram.total).toBe(100);
    expect(histogram.percentile(0.5)).toBeCloseTo(10, 6);
    expect(histogram.percentile(0.99)).toBeCloseTo(10, 6);
    expect(histogram.percentile(0.995)).toBeCloseTo(1_000, 6);
    expect(histogram.meanMs).toBeCloseTo((10 * 99 + 1_000) / 100, 9);
  });

  it('the average hides the tail that p99 shows (level 8.2)', () => {
    const replicas = filled([30, 75], [1_500, 25]); // three healthy replicas, one bad disk
    expect(replicas.percentile(0.5)).toBeCloseTo(30, 6);
    expect(replicas.meanMs).toBeCloseTo(397.5, 6);
    expect(replicas.percentile(0.99)).toBeCloseTo(1_500, 6);
  });

  it('latencies beyond the table still report their real size', () => {
    const slow = filled([25_500, 10]); // a full Legacy Counter queue: 25.5 s
    expect(slow.percentile(0.99)).toBeCloseTo(25_500, 3);
    const instant = filled([0.25, 10]);
    expect(instant.percentile(0.5)).toBeCloseTo(0.25, 6);
  });

  it('merging with sign -1 takes a histogram back out', () => {
    const a = filled([20, 5]);
    const b = filled([900, 2]);
    a.merge(b);
    expect(a.total).toBe(7);
    expect(a.percentile(1)).toBeCloseTo(900, 6);
    a.merge(b, -1);
    expect(a.total).toBe(5);
    expect(a.percentile(1)).toBeCloseTo(20, 6);
  });
});

describe('WindowedHistogram: a 5-second ring of per-tick histograms', () => {
  it('keeps a sample for exactly the window, then forgets it', () => {
    const window = new WindowedHistogram();
    window.add(250, 4);
    for (let tick = 0; tick < WINDOW_TICKS - 1; tick++) window.advance();
    expect(window.total).toBe(4);
    expect(window.percentile(0.99)).toBeCloseTo(250, 6);
    window.advance();
    expect(window.total).toBe(0);
    expect(window.percentile(0.99)).toBe(0);
  });

  it('follows the recent past, not the whole run', () => {
    const window = new WindowedHistogram();
    for (let tick = 0; tick < 200; tick++) {
      window.add(2_000, 10); // a bad spell
      window.advance();
    }
    for (let tick = 0; tick < WINDOW_TICKS; tick++) {
      window.add(20, 10); // recovered
      window.advance();
    }
    expect(window.percentile(0.99)).toBeCloseTo(20, 6);
    expect(window.meanMs).toBeCloseTo(20, 6);
  });

  it('the running sum always matches a rebuild from the last 100 ticks', () => {
    const rng = new Rng('window');
    const window = new WindowedHistogram();
    const recent: { ms: number; weight: number }[][] = [];
    let worst = 0;
    for (let tick = 0; tick < 1_000; tick++) {
      const samples = Array.from({ length: rng.int(6) }, () => ({ ms: sampleMs(rng), weight: rng.range(0.1, 40) }));
      for (const { ms, weight } of samples) window.add(ms, weight);
      recent.push(samples);
      if (recent.length > WINDOW_TICKS) recent.shift();

      if (tick % 37 === 0) {
        const rebuilt = filled(...recent.flat().map(({ ms, weight }): [number, number] => [ms, weight]));
        expect(window.total).toBeCloseTo(rebuilt.total, 6);
        for (const q of [0.5, 0.95, 0.99]) {
          worst = Math.max(worst, Math.abs(window.percentile(q) - rebuilt.percentile(q)) / rebuilt.percentile(q));
        }
      }
      window.advance();
    }
    expect(worst).toBeLessThan(1e-6);
  });

  it('drains to exactly empty after long runs of fractional weights', () => {
    const rng = new Rng('drift');
    const window = new WindowedHistogram();
    for (let tick = 0; tick < 5_000; tick++) {
      window.add(sampleMs(rng), 33.3);
      window.advance();
    }
    for (let tick = 0; tick < WINDOW_TICKS; tick++) window.advance();
    expect(window.total).toBe(0);
    expect(window.percentile(0.99)).toBe(0);
  });
});
