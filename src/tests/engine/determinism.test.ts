import { describe, expect, it } from 'vitest';
import { Rng, hashSeed, zipfCdf } from '../../engine/core/Rng';
import { RateAccumulator, secondsToTicks } from '../../engine/core/Tick';
import { Capacity } from '../../engine/queue/Capacity';
import { type Work, WorkQueue } from '../../engine/queue/WorkQueue';
import { Simulation } from '../../engine/index';
import { theCashier } from '../../levels/worlds/w0-foundations/L0_1_TheCashier';

interface Particle extends Work {
  key: number;
}

/** A tick-stamped player action, as ActionLog will record them. */
interface Action {
  tick: number;
  workers?: number;
  serviceMs?: number;
}

/** FNV-1a over the raw bytes of every metric, so a one-bit drift anywhere changes the digest. */
function metricsHasher() {
  const cell = new Float64Array(1);
  const bytes = new Uint8Array(cell.buffer);
  let hash = 0x811c9dc5;
  return {
    add(value: number): void {
      cell[0] = value;
      for (const byte of bytes) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193);
      }
    },
    digest: (): string => (hash >>> 0).toString(16).padStart(8, '0'),
  };
}

const LEVEL_TICKS = secondsToTicks(180);
const OPTIMIZE_AT_30S: Action[] = [{ tick: secondsToTicks(30), serviceMs: 14 }];

/**
 * A full-length level on one node that touches every stochastic path: random
 * weights, priorities, Zipf keys, zombies, error rounding, plus overload,
 * drops, shedding and the degradation curve.
 */
function runLevel(seed: string, actions: Action[] = OPTIMIZE_AT_30S) {
  const rng = new Rng(seed);
  const capacity = new Capacity(4, 20);
  const queue = new WorkQueue<Particle>({ maxSize: 200, mode: 'priority', shedTimedOut: true });
  const arrivals = new RateAccumulator();
  const keys = zipfCdf(1_000);
  const metrics = metricsHasher();
  const totals = { completed: 0, rejected: 0, shed: 0, failed: 0 };

  for (let tick = 0; tick < LEVEL_TICKS; tick++) {
    for (const action of actions) {
      if (action.tick !== tick) continue;
      capacity.workers = action.workers ?? capacity.workers;
      capacity.serviceMs = action.serviceMs ?? capacity.serviceMs;
    }

    const particlesPerSecond = 40 + (100 * tick) / LEVEL_TICKS; // ramps from under to well over capacity
    let offered = 0;
    let rejected = 0;
    for (let i = arrivals.take(particlesPerSecond); i > 0; i--) {
      const particle: Particle = {
        weight: 1 + rng.int(3),
        priority: rng.chance(0.1) ? 1 : 0,
        key: rng.zipf(keys),
        zombie: rng.chance(0.02),
      };
      offered += particle.weight;
      if (!queue.offer(particle)) rejected += particle.weight;
    }

    capacity.observe(offered);
    const result = queue.process(capacity.budget());
    for (const { item, at } of result.completed) {
      totals.failed += rng.round(item.weight * 0.05);
      metrics.add(item.key);
      metrics.add(at);
    }
    totals.completed += result.completed.length;
    totals.rejected += rejected;
    totals.shed += result.shed.length;
    for (const value of [queue.depth, result.served, rejected, capacity.rho, totals.failed]) metrics.add(value);
  }
  return { hash: metrics.digest(), ...totals };
}

describe('determinism: same seed + same actions = same run', () => {
  const baseline = runLevel('w0-l1#1');

  it('replays to an identical metrics hash', () => {
    expect(runLevel('w0-l1#1')).toEqual(baseline);
  });

  it('the scenario really exercises drops, shedding and error rounding', () => {
    expect(baseline.completed).toBeGreaterThan(10_000);
    expect(baseline.rejected).toBeGreaterThan(0);
    expect(baseline.shed).toBeGreaterThan(0);
    expect(baseline.failed).toBeGreaterThan(0);
  });

  it('a different attempt seed diverges', () => {
    expect(runLevel('w0-l1#2').hash).not.toBe(baseline.hash);
  });

  it('the same action one tick later diverges', () => {
    const shifted: Action[] = [{ tick: secondsToTicks(30) + 1, serviceMs: 14 }];
    expect(runLevel('w0-l1#1', shifted).hash).not.toBe(baseline.hash);
  });
});

describe('determinism: a whole level', () => {
  /** Every HUD sample and every node sample of a full run of level 0.1, folded into one digest. */
  function playLevel(attempt: number, actions = theCashier.solution.actions): string {
    const sim = new Simulation(theCashier, { attempt, actions });
    const verdict = sim.run();
    const metrics = metricsHasher();
    const series = [...Object.values(sim.telemetry.hud), ...[...sim.telemetry.nodes.values()].flatMap((node) => Object.values(node))];
    for (const one of series) for (let i = 0; i < one.length; i++) metrics.add(one.at(i));
    for (const value of [verdict.latencyMs, verdict.availability, verdict.bill, sim.telemetry.terminal, sim.events.length]) metrics.add(value);
    return metrics.digest();
  }

  it('same level + attempt + actions gives an identical metrics hash', () => {
    expect(playLevel(1)).toBe(playLevel(1));
  });

  it('another attempt, or another action log, gives a different run', () => {
    expect(playLevel(2)).not.toBe(playLevel(1));
    expect(playLevel(1, [])).not.toBe(playLevel(1));
  });
});

describe('Rng', () => {
  it('mulberry32 matches the reference stream', () => {
    const rng = new Rng(1);
    const stream = [rng.next(), rng.next(), rng.next(), rng.next()];
    expect(stream).toEqual(MULBERRY32_SEED_1);
  });

  it('string seeds hash stably and attempts differ', () => {
    expect(hashSeed('w0-l1#1')).toBe(hashSeed('w0-l1#1'));
    expect(new Rng('w0-l1#1').next()).toBe(new Rng(hashSeed('w0-l1#1')).next());
    expect(new Rng('w0-l1#1').next()).not.toBe(new Rng('w0-l1#2').next());
  });

  it('restoring state resumes the exact stream (replay checkpoints)', () => {
    const rng = new Rng('checkpoint');
    for (let i = 0; i < 100; i++) rng.next();
    const saved = rng.state;
    const expected = [rng.next(), rng.next(), rng.next()];
    rng.state = saved;
    expect([rng.next(), rng.next(), rng.next()]).toEqual(expected);
  });

  it('stochastic rounding is unbiased for fractional weights', () => {
    const rng = new Rng(7);
    const draws = 200_000;
    let total = 0;
    for (let i = 0; i < draws; i++) total += rng.round(33.3 * 0.001); // one orb at 10,000 RPS, baseline error rate
    expect(total / draws).toBeCloseTo(0.0333, 2);
  });

  it('Zipf: the top key of 100,000 at s = 1 carries about 8% of traffic', () => {
    const cdf = zipfCdf(100_000);
    expect(cdf[0]).toBeCloseTo(0.0827, 3);
    expect(cdf.at(-1)).toBe(1);

    const rng = new Rng('zipf');
    const draws = 200_000;
    let top = 0;
    let lowest = Infinity;
    let highest = 0;
    for (let i = 0; i < draws; i++) {
      const rank = rng.zipf(cdf);
      lowest = Math.min(lowest, rank);
      highest = Math.max(highest, rank);
      if (rank === 1) top += 1;
    }
    expect(top / draws).toBeCloseTo(0.0827, 2);
    expect(lowest).toBe(1);
    expect(highest).toBeLessThanOrEqual(100_000);
  });
});

/** First four outputs of the canonical mulberry32 for seed 1. Pinned: replays depend on this exact stream. */
const MULBERRY32_SEED_1 = [0.6270739405881613, 0.002735721180215478, 0.5274470399599522, 0.9810509674716741];
