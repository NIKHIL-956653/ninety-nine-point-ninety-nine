import { describe, expect, it } from 'vitest';
import { formatReport, validateCampaign } from '../../../scripts/validate-levels';
import { CAMPAIGN } from '../../levels/campaign';
import { Simulation } from '../../engine/index';
import { theCashier } from '../../levels/worlds/w0-foundations/L0_1_TheCashier';

describe('campaign: every level carries its own proof', () => {
  const reports = validateCampaign(CAMPAIGN);
  console.log(`\n${formatReport(reports)}\n`);

  it.each(reports)('$id $title: the broken board fails on its lesson and the reference solution passes', (report) => {
    expect(report.problems).toEqual([]);
  });

  it('level ids are unique', () => {
    expect(new Set(CAMPAIGN.map((level) => level.id)).size).toBe(CAMPAIGN.length);
  });

  it('holds up on other seeds, not just attempt 1', () => {
    for (const attempt of [2, 3, 4]) expect(validateCampaign(CAMPAIGN, attempt).flatMap((report) => report.problems)).toEqual([]);
  }, 120_000);
});

describe('0.1 The Cashier plays out as written', () => {
  /** Runs the level and notes when each kind of failure first appears, in seconds. */
  function play(actions = theCashier.solution.actions.slice(0, 0)) {
    const sim = new Simulation(theCashier, { actions });
    const first: Record<number, number> = {};
    let peakQueue = 0;
    let slowestMs = 0;
    const record = sim.telemetry.record.bind(sim.telemetry);
    sim.telemetry.record = (request) => {
      if (request.status !== undefined) first[request.status] ??= sim.tick / 20;
      if (request.status === 200) slowestMs = Math.max(slowestMs, request.latencyMs ?? 0);
      record(request);
    };
    const depthAt: Record<number, number> = {};
    while (!sim.done) {
      sim.step();
      const depth = sim.topology.nodes.get('counter')?.queue.depth ?? 0;
      peakQueue = Math.max(peakQueue, depth);
      if (sim.tick % 200 === 0) depthAt[sim.tick / 20] = depth;
    }
    return { sim, verdict: sim.verdict(), first, peakQueue, slowestMs, depthAt };
  }

  it('broken: the queue grows one request a second and the first 503 lands at 0:50', () => {
    const { first, depthAt, peakQueue } = play();
    expect(depthAt[20]).toBeCloseTo(20, 0);
    expect(depthAt[40]).toBeCloseTo(40, 0);
    expect(first[503]).toBeGreaterThan(49);
    expect(first[503]).toBeLessThan(51);
    expect(peakQueue).toBeLessThanOrEqual(50);
  });

  it('broken: no timeout hides the lesson, latency climbs to 25 s, and it ends in Meltdown', () => {
    const { first, slowestMs, verdict } = play();
    expect(first[504]).toBeUndefined();
    expect(slowestMs).toBeGreaterThan(24_000);
    expect(slowestMs).toBeLessThan(26_000);
    expect(verdict.failed).toEqual(['latency', 'availability']);
    expect(verdict.meltdownTick).toBeDefined();
  });

  it('solved: three uses of Optimize Code pass every line inside budget, with no 503', () => {
    const { verdict, first, peakQueue } = play(theCashier.solution.actions);
    expect(verdict.pass).toBe(true);
    expect(verdict.stars).toBeGreaterThanOrEqual(2); // $30 of a $40 budget
    expect(verdict.latencyMs).toBeLessThan(1500);
    expect(verdict.availability).toBeGreaterThanOrEqual(0.99);
    expect(first[503]).toBeUndefined();
    expect(peakQueue).toBeLessThan(10); // the lunch rush is absorbed by the queue
  });

  it('two uses are not enough: 245 ms is 4.1 RPS against a 5 RPS wave', () => {
    expect(play(theCashier.solution.actions.slice(0, 2)).verdict.pass).toBe(false);
  });
});
