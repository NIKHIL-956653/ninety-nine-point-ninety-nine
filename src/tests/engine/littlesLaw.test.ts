import { describe, expect, it } from 'vitest';
import { RateAccumulator, TICKS_PER_SECOND, TICK_MS, secondsToTicks, ticksToSeconds } from '../../engine/core/Tick';
import { Capacity, type DegradationCurve, effectiveCapacity, nominalCapacity } from '../../engine/queue/Capacity';
import { type Work, WorkQueue } from '../../engine/queue/WorkQueue';

/** A particle that remembers what it saw on the way in. */
interface Probe extends Work {
  bornTick: number;
  /** L_q: request units in the queue right after admission, this particle included. */
  ahead: number;
  /** C_eff at admission, requests per second. */
  cEff: number;
}

interface Scenario {
  workers: number;
  serviceMs: number;
  maxQueue: number;
  particlesPerSecond: number;
  weight: number;
  seconds: number;
  curve?: DegradationCurve;
}

interface Sample {
  admittedS: number;
  measuredMs: number;
  predictedMs: number;
}

/** One source feeding one node, headless: spawn, admit, process. The same order Simulation will use. */
function simulate(sc: Scenario) {
  const capacity = new Capacity(sc.workers, sc.serviceMs, sc.curve);
  const queue = new WorkQueue<Probe>({ maxSize: sc.maxQueue });
  const arrivals = new RateAccumulator();
  const samples: Sample[] = [];
  const depthBySecond: number[] = [];
  let firstRejectS: number | undefined;

  for (let tick = 0; tick < secondsToTicks(sc.seconds); tick++) {
    const spawned = arrivals.take(sc.particlesPerSecond);
    capacity.observe(spawned * sc.weight);
    const cEff = capacity.effective;
    for (let i = 0; i < spawned; i++) {
      const probe: Probe = { weight: sc.weight, bornTick: tick, ahead: 0, cEff };
      if (queue.offer(probe)) probe.ahead = queue.depth;
      else firstRejectS ??= ticksToSeconds(tick);
    }
    for (const { item, at } of queue.process(capacity.budget()).completed) {
      samples.push({
        admittedS: ticksToSeconds(item.bornTick),
        measuredMs: (tick + at - item.bornTick) * TICK_MS,
        predictedMs: (item.ahead / item.cEff) * 1000,
      });
    }
    if ((tick + 1) % TICKS_PER_SECOND === 0) depthBySecond.push(queue.depth);
  }
  return { capacity, samples, depthBySecond, firstRejectS };
}

const worstRelativeError = (samples: Sample[]): number =>
  Math.max(...samples.map((s) => Math.abs(s.measuredMs - s.predictedMs) / s.predictedMs));

describe('Capacity', () => {
  it('C = W * 1000 / S matches the App Server tier table', () => {
    expect([4, 8, 16, 32, 64].map((workers) => nominalCapacity(workers, 20))).toEqual([200, 400, 800, 1600, 3200]);
    expect(nominalCapacity(1, 500)).toBe(2); // Legacy Counter, level 0.1
  });

  it('degradation leaves capacity alone below the knee and serves two-thirds at rho = 1', () => {
    expect(effectiveCapacity(300, 0.5)).toBe(300);
    expect(effectiveCapacity(300, 0.8)).toBe(300);
    expect(effectiveCapacity(300, 1)).toBeCloseTo(200, 9);
    expect(effectiveCapacity(300, 1, { knee: 0.8, kappa: 0 })).toBe(300);
  });

  it('rho is capped at 1 inside the curve: overload never costs more than a third of capacity', () => {
    expect(effectiveCapacity(300, 1.5)).toBeCloseTo(200, 9);
    expect(effectiveCapacity(300, 25)).toBeCloseTo(200, 9);
  });

  it('rho stays steady at a trickle: 3 RPS on a 2 RPS counter reads 1.5, not 1.0 to 2.0', () => {
    const capacity = new Capacity(1, 500);
    const arrivals = new RateAccumulator();
    let [low, high] = [Infinity, 0];
    for (let tick = 0; tick < 400; tick++) {
      capacity.observe(arrivals.take(3));
      if (tick < 100) continue;
      [low, high] = [Math.min(low, capacity.rho), Math.max(high, capacity.rho)];
    }
    expect(low).toBeCloseTo(1.5, 3);
    expect(high).toBeCloseTo(1.5, 3);
  });

  it('rho converges on arrival rate over capacity', () => {
    const capacity = new Capacity(4, 20);
    for (let tick = 0; tick < 400; tick++) capacity.observe(9); // 180 RPS against C = 200
    expect(capacity.rho).toBeCloseTo(0.9, 6);
    expect(capacity.effective).toBeCloseTo(200 / 1.125, 6);
  });
});

describe("Little's Law: W_q = L_q / C_eff", () => {
  // rho = 0.9 sits past the knee, so C_eff = C / 1.125 falls just under the arrival
  // rate and a real queue builds. That is the regime the blueprint asks us to verify.
  const cases: (Scenario & { name: string })[] = [
    { name: 'unit particles: 180 RPS on C = 200', workers: 4, serviceMs: 20, maxQueue: 200, particlesPerSecond: 180, weight: 1, seconds: 60 },
    { name: 'weighted bundles: 10,800 RPS as 300 orbs/s on C = 12,000', workers: 240, serviceMs: 20, maxQueue: 12_000, particlesPerSecond: 300, weight: 36, seconds: 60 },
  ];

  it.each(cases)('holds within 2% at rho = 0.9 ($name)', (scenario) => {
    const { capacity, samples, firstRejectS } = simulate(scenario);
    const settled = samples.filter((s) => s.admittedS >= 10); // skip the EWMA warm-up

    expect(capacity.rho).toBeCloseTo(0.9, 4);
    expect(firstRejectS).toBeUndefined();
    expect(settled.length).toBeGreaterThan(5_000);
    expect(Math.max(...settled.map((s) => s.measuredMs))).toBeGreaterThan(300); // a real queue, not an idle node
    expect(worstRelativeError(settled)).toBeLessThan(0.02);
  });

  it('weights change the picture, not the physics: both cases wait the same', () => {
    const [unit, bundled] = cases.map((scenario) => simulate(scenario).samples.at(-1)?.measuredMs ?? NaN);
    expect(unit).toBeGreaterThan(700);
    expect(Math.abs((bundled ?? NaN) - (unit ?? NaN)) / (unit ?? NaN)).toBeLessThan(0.005); // one orb of granularity
  });
});

describe('Level 0.1, the broken Cashier: 3 RPS into 1 worker x 500 ms', () => {
  // kappa = 0 isolates the queue: the level text assumes the counter keeps its nominal 2 RPS under overload.
  const run = simulate({
    workers: 1,
    serviceMs: 500,
    maxQueue: 50,
    particlesPerSecond: 3,
    weight: 1,
    seconds: 60,
    curve: { knee: 0.8, kappa: 0 },
  });

  it('serves exactly its capacity: 2 RPS from a 0.1-request budget per tick', () => {
    expect(run.samples.length).toBeGreaterThanOrEqual(119);
    expect(run.samples.length).toBeLessThanOrEqual(120);
  });

  it('queue depth grows by lambda - C = 1 request per second', () => {
    const [at20s = NaN, at40s = NaN] = [run.depthBySecond[19], run.depthBySecond[39]];
    expect(at40s - at20s).toBeCloseTo(20, 6);
    expect(at20s).toBeGreaterThan(20); // the first orb arrives a third of a second in
    expect(at20s).toBeLessThan(21);
  });

  it('latency climbs in a straight line with the queue', () => {
    const late = run.samples.filter((s) => s.admittedS >= 5);
    expect(late.length).toBeGreaterThan(50);
    expect(worstRelativeError(late)).toBeLessThan(0.02);
    const admittedAt20s = late.find((s) => s.admittedS >= 20);
    expect(admittedAt20s?.measuredMs).toBeGreaterThan(9_500); // ~20 queued at 2 RPS = ~10 s
    expect(admittedAt20s?.measuredMs).toBeLessThan(11_000);
  });

  it('the queue fills and the first 503 lands at about 0:50', () => {
    expect(run.firstRejectS).toBeGreaterThanOrEqual(48);
    expect(run.firstRejectS).toBeLessThanOrEqual(51);
    expect(Math.max(...run.depthBySecond)).toBeLessThanOrEqual(50);
  });
});
