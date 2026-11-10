import { describe, expect, it } from 'vitest';
import { Status } from '../../engine/core/Request';
import { secondsToTicks } from '../../engine/core/Tick';
import { Cost } from '../../engine/metrics/Cost';
import { Sla } from '../../engine/metrics/Sla';
import { SERIES_TICKS, Series, Telemetry } from '../../engine/metrics/Telemetry';
import type { SlaSpec } from '../../levels/schema/SlaSpec';
import { finished, request } from './fixtures';

const spec: SlaSpec = { latency: { percentile: 0.99, maxMs: 100 }, availability: 0.99, budget: 100 };

/** A telemetry + cost + SLA trio with helpers to feed finished requests and close ticks. */
function bench(sla: SlaSpec = spec, runRate = 50) {
  const telemetry = new Telemetry(new Set(sla.endpoints));
  const cost = new Cost();
  const scoring = new Sla(sla, telemetry, cost);
  let tick = 0;
  const feed = (status: Status, count = 1, latencyMs = 10, endpoint?: string) => {
    for (let i = 0; i < count; i++) {
      const r = finished(status, latencyMs, endpoint === undefined ? {} : { endpoint });
      telemetry.record(r);
      scoring.record(r);
    }
  };
  const ticks = (count: number, each: () => void = () => undefined) => {
    for (let i = 0; i < count; i++) {
      each();
      cost.accrue(runRate);
      telemetry.endTick([], runRate);
      scoring.endTick(tick++);
    }
  };
  return { telemetry, cost, scoring, feed, ticks };
}

describe('Series', () => {
  it('keeps one level of samples and overwrites the oldest first', () => {
    const series = new Series(4);
    expect(series.last).toBe(0);
    for (const value of [1, 2, 3]) series.push(value);
    expect([series.length, series.at(0), series.last]).toEqual([3, 1, 3]);
    for (const value of [4, 5, 6]) series.push(value);
    expect([series.length, series.at(0), series.at(3), series.last]).toEqual([4, 3, 6, 6]);
    expect(SERIES_TICKS).toBe(secondsToTicks(180));
  });
});

describe('Telemetry', () => {
  it('counts request units by status class; availability counts 5xx and timeouts only', () => {
    const { telemetry, feed } = bench();
    feed(Status.Ok, 90);
    feed(Status.NotFound, 4);
    feed(Status.Unavailable, 3);
    feed(Status.Timeout, 2);
    feed(Status.ServerError, 1);
    expect(telemetry.byClass).toEqual({ '2xx': 90, '3xx': 0, '4xx': 4, '5xx': 6 });
    expect([telemetry.terminal, telemetry.failed]).toEqual([100, 6]);
    expect(telemetry.availability).toBeCloseTo(0.94, 12);
  });

  it('weighs bundles in request units', () => {
    const { telemetry } = bench();
    telemetry.record(finished(Status.Ok, 10, { weight: 33.3 }));
    telemetry.record(finished(Status.Unavailable, 0, { weight: 11.1 }));
    expect(telemetry.availability).toBeCloseTo(0.75, 12);
  });

  it('a 4xx on a functional-requirement endpoint is a failure', () => {
    const { telemetry, feed } = bench({ ...spec, endpoints: ['GET /cart'] });
    feed(Status.NotFound, 1, 5, 'GET /cart');
    feed(Status.NotFound, 1, 5, 'GET /other');
    expect(telemetry.failed).toBe(1);
  });

  it('measures latency on the requests that succeeded', () => {
    const { telemetry, feed } = bench();
    feed(Status.Ok, 99, 40);
    feed(Status.Timeout, 50, 3000);
    expect(telemetry.latency.total).toBe(99);
    expect(telemetry.latency.percentile(0.99)).toBeCloseTo(40, 6);
  });

  it('refuses a request that is still in flight', () => {
    expect(() => new Telemetry().record(request())).toThrow(/in flight/);
  });

  it('samples the HUD series every tick: RPS by outcome, windowed percentiles, availability, burn', () => {
    const { telemetry, feed, ticks } = bench();
    ticks(20, () => {
      feed(Status.Ok, 8, 25);
      feed(Status.NotFound, 1);
      feed(Status.Unavailable, 1);
    });
    const { okRps, clientErrorRps, failedRps, p99, availability, burn } = telemetry.hud;
    expect([okRps.last, clientErrorRps.last, failedRps.last]).toEqual([160, 20, 20]);
    expect(p99.last).toBeCloseTo(25, 6);
    expect(availability.last).toBeCloseTo(0.9, 6);
    expect(burn.last).toBe(50);
    expect(okRps.length).toBe(20);
  });

  it('recent availability covers the last 5 seconds, then forgets', () => {
    const { telemetry, feed, ticks } = bench();
    ticks(1, () => feed(Status.Unavailable, 10));
    expect(telemetry.recentAvailability).toBe(0);
    ticks(99, () => feed(Status.Ok, 1));
    expect(telemetry.recentAvailability).toBeCloseTo(99 / 109, 12);
    ticks(1, () => feed(Status.Ok, 1));
    expect(telemetry.recentAvailability).toBe(1);
    ticks(200);
    expect(telemetry.recentAvailability).toBe(1); // silence is not an outage
  });
});

describe('Cost', () => {
  it('bills the time-weighted average: big for a spike, small afterwards', () => {
    const cost = new Cost();
    for (let tick = 0; tick < 100; tick++) cost.accrue(40);
    for (let tick = 0; tick < 100; tick++) cost.accrue(640);
    expect(cost.bill).toBe(340);
    expect(cost.runRate).toBe(640);
    expect(new Cost().bill).toBe(0);
  });

  it('adds egress at $0.09 per GB and messages at $0.40 per million', () => {
    const cost = new Cost();
    cost.accrue(100);
    cost.addEgress(10e9);
    cost.addMessages(2_500_000);
    expect(cost.bill).toBeCloseTo(100 + 0.9 + 1, 9);
  });

  it('minimum billing: an instance removed after 10 s still pays for the other 50', () => {
    const cost = new Cost();
    cost.start('autoscaled', secondsToTicks(20));
    for (let tick = 0; tick < secondsToTicks(100); tick++) cost.accrue(0);
    cost.stop('autoscaled', 120, secondsToTicks(30));
    expect(cost.bill).toBeCloseTo((50 * 120) / 100, 9); // 50 s x $120 over a 100 s level
  });

  it('an instance that lived its minute, or was never started, owes nothing extra', () => {
    const cost = new Cost();
    cost.start('steady', 0);
    for (let tick = 0; tick < secondsToTicks(90); tick++) cost.accrue(80);
    cost.stop('steady', 80, secondsToTicks(61));
    cost.stop('ghost', 500, secondsToTicks(5));
    expect(cost.bill).toBe(80);
  });
});

describe('Sla', () => {
  it('passes only when all four lines hold, and names each one that broke', () => {
    const clean = bench();
    clean.ticks(10, () => clean.feed(Status.Ok, 10, 50));
    expect(clean.scoring.verdict()).toMatchObject({ pass: true, failed: [], bill: 50 });

    const slow = bench();
    slow.ticks(10, () => slow.feed(Status.Ok, 10, 250));
    expect(slow.scoring.verdict()).toMatchObject({ pass: false, stars: 0, failed: ['latency'] });

    const flaky = bench();
    flaky.ticks(10, () => (flaky.feed(Status.Ok, 9), flaky.feed(Status.ServerError)));
    expect(flaky.scoring.verdict().failed).toEqual(['availability']);

    const pricey = bench(spec, 101);
    pricey.ticks(10, () => pricey.feed(Status.Ok));
    expect(pricey.scoring.verdict().failed).toEqual(['budget']);

    const corrupt = bench({ ...spec, integrity: { staleReads: 0, lostWrites: 5 } });
    corrupt.ticks(10, () => corrupt.feed(Status.Ok));
    corrupt.telemetry.count('lostWrites', 5);
    expect(corrupt.scoring.verdict().pass).toBe(true);
    corrupt.telemetry.count('staleReads');
    expect(corrupt.scoring.verdict().failed).toEqual(['integrity']);
  });

  it('a board that costs 101% of budget fails, however well it ran', () => {
    const run = bench(spec, 101);
    run.ticks(100, () => run.feed(Status.Ok, 5, 20));
    expect(run.scoring.verdict()).toMatchObject({ pass: false, availability: 1 });
  });

  it('the error budget is requests x (1 - target) minus failures: 99.9% of 54,000 allows 54', () => {
    const run = bench({ ...spec, availability: 0.999 });
    run.telemetry.record(finished(Status.Ok, 10, { weight: 53_990 }));
    run.telemetry.record(finished(Status.Unavailable, 0, { weight: 10 }));
    expect(run.scoring.errorBudgetLeft).toBeCloseTo(44, 6);
  });

  it('stars: one for the pass, one at 80% of budget or less, one for a clean unpaused run', () => {
    const cheapAndClean = bench(spec, 80);
    cheapAndClean.ticks(400, () => cheapAndClean.feed(Status.Ok, 2, 20));
    expect(cheapAndClean.scoring.verdict()).toMatchObject({ stars: 3, breachedWindows: 0 });
    expect(cheapAndClean.scoring.verdict(true).stars).toBe(2); // paused

    const fullPrice = bench(spec, 81);
    fullPrice.ticks(400, () => fullPrice.feed(Status.Ok, 2, 20));
    expect(fullPrice.scoring.verdict().stars).toBe(2);
  });

  it('one bad 10-second window costs the third star even when the level still passes', () => {
    const run = bench(spec, 80);
    run.ticks(200, () => run.feed(Status.Ok, 50, 20));
    run.ticks(200, () => run.feed(Status.Ok, 1, 400)); // a slow spell, small enough to hide in the level-wide p99
    run.ticks(200, () => run.feed(Status.Ok, 50, 20));
    expect(run.scoring.verdict()).toMatchObject({ pass: true, stars: 2, breachedWindows: 1 });
  });

  it('Meltdown: 15 seconds under 50% availability ends the run as a failure', () => {
    const run = bench();
    run.ticks(secondsToTicks(30), () => run.feed(Status.Ok, 5));
    run.ticks(secondsToTicks(15) - 1, () => run.feed(Status.Unavailable, 5));
    expect(run.scoring.meltdownTick).toBeUndefined();
    run.ticks(secondsToTicks(5), () => run.feed(Status.Unavailable, 5));
    const tick = run.scoring.meltdownTick ?? 0;
    expect(tick / 20).toBeGreaterThan(45); // 30 s of health, ~2.5 s for the 5 s window to tip under half, then 15 s
    expect(tick / 20).toBeLessThan(49);
    expect(run.scoring.verdict()).toMatchObject({ pass: false, failed: ['availability'] });
  });
});
