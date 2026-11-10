import { describe, expect, it } from 'vitest';
import { TICK_MS, secondsToTicks } from '../../engine/core/Tick';
import { type Simulation, createSimulation } from '../../engine/index';
import type { WaveSpec } from '../../levels/schema/WaveSpec';
import { app, client, db, flatWave, level } from './fixtures';

/** Request units on wires or in queues: everything that has been born but has not finished. */
const inFlight = (sim: Simulation): number =>
  sim.router.transits.reduce((sum, transit) => sum + (transit.request.terminal ? 0 : transit.request.weight), 0) +
  [...sim.topology.nodes.values()].reduce((sum, node) => sum + node.queue.depth, 0);

/** `rps` for 8 seconds, then silence: by the end of a 10-second level everything born has finished. */
const burst = (rps: number): WaveSpec => ({ keyframes: [{ t: 0, rps }, { t: 7.999, rps }, { t: 8, rps: 0 }], mix: [{ kind: 'read', share: 1 }] });

const node = (sim: Simulation, id: string) => {
  const found = sim.topology.nodes.get(id);
  if (!found) throw new Error(`no node ${id}`);
  return found;
};

describe('Simulation: latency is the sum of the path', () => {
  it('an unloaded request takes exactly its wires and service times: 2 + 20 + 2 + 2 + 2 + 2 = 30 ms', () => {
    const sim = createSimulation(level());
    sim.run();
    const { latency } = sim.telemetry;
    expect(latency.total).toBeGreaterThan(990);
    expect(latency.meanMs).toBeCloseTo(30, 6);
    expect(latency.maxMs).toBeCloseTo(30, 6); // not one request was rounded up to a tick
    expect(latency.percentile(0.99)).toBeCloseTo(30, 4);
  });

  it('wire latency counts once each way', () => {
    const board = { nodes: [client(), app(), db()], links: [{ from: 'src', to: 'app', latencyMs: 80 }, { from: 'app', to: 'db' }] };
    const sim = createSimulation(level({ board }));
    sim.run();
    expect(sim.telemetry.latency.meanMs).toBeCloseTo(80 + 20 + 2 + 2 + 2 + 80, 6);
  });

  it('accounts for every request unit: finished + in flight = spawned, and all of it finishes', () => {
    const sim = createSimulation(level());
    sim.run();
    expect(sim.telemetry.terminal + inFlight(sim)).toBeCloseTo(1000, 9);
    expect(sim.telemetry.byClass['2xx']).toBe(sim.telemetry.terminal);

    const drained = createSimulation(level({ wave: burst(100) }));
    drained.run();
    expect(drained.telemetry.terminal).toBe(800);
    expect(inFlight(drained)).toBe(0);
  });

  it('weights keep the physics exact above V_MAX: 2,400 RPS as 300 orbs a second', () => {
    const board = { nodes: [client(), app('app', { tier: '2XL' }), db('db', { tier: 'XL' })], links: level().board.links };
    const sim = createSimulation(level({ board, wave: burst(2400) }));
    while (sim.tick < secondsToTicks(7)) sim.step();
    expect(node(sim, 'app').rho).toBeCloseTo(2400 / 3200, 3);
    expect(sim.router.transits.length).toBeGreaterThan(0);
    expect(sim.router.transits.every((transit) => Math.abs(transit.request.weight - 8) < 1e-9)).toBe(true);
    sim.run();
    expect(sim.telemetry.terminal).toBeCloseTo(19_200, 6); // 8 s x 2,400 RPS, every unit accounted for
    expect(sim.telemetry.latency.maxMs).toBeCloseTo(30, 6); // below the knee a bundle of 8 is as fast as a single request
  });
});

describe('Simulation: failure modes', () => {
  it('an overloaded server fills its queue and sheds the excess as 503', () => {
    const sim = createSimulation(level({ wave: burst(400) })); // S serves 200
    while (sim.tick < secondsToTicks(7)) sim.step();
    expect(node(sim, 'app').health).toBe('critical');
    sim.run();
    const { telemetry } = sim;
    expect(telemetry.byClass['5xx']).toBeGreaterThan(1200);
    expect(telemetry.availability).toBeLessThan(0.6);
    expect(sim.events.some((event) => event.code === 'QUEUE_FULL' && event.nodeId === 'app')).toBe(true);
    expect(telemetry.terminal).toBeCloseTo(3200, 6); // served or shed, each exactly once
  });

  it('clients give up at their timeout, and the abandoned work still burns the server', () => {
    const board = { nodes: [client('src', { timeoutMs: 400 }), app(), db()], links: level().board.links };
    const sim = createSimulation(level({ board, wave: burst(400) }));
    let zombieWork = 0;
    const app1 = node(sim, 'app');
    const step = app1.step.bind(app1);
    app1.step = (tick, rng) => {
      const result = step(tick, rng);
      zombieWork += result.zombieWeight;
      return result;
    };
    sim.run();
    expect(zombieWork).toBeGreaterThan(500);
    expect(sim.telemetry.latency.maxMs).toBeLessThanOrEqual(400); // nothing slower than the timeout ever counts as a success
    expect(sim.telemetry.terminal).toBeCloseTo(3200, 6); // a zombie is counted once, as the 504 it became
  });

  it('a dead node answers 503 until it boots, then serves again', () => {
    const sim = createSimulation(level());
    while (sim.tick < secondsToTicks(2)) sim.step();
    const dropped = node(sim, 'app').crash(sim.tick);
    for (const request of dropped) sim.telemetry.record(request);
    const before = sim.telemetry.byClass['5xx'];
    while (sim.tick < secondsToTicks(6)) sim.step();
    expect(sim.telemetry.byClass['5xx'] - before).toBeGreaterThan(390); // 5 s of 100 RPS, less what was already in flight
    const failedAtRevival = sim.telemetry.failed;
    sim.run();
    expect(node(sim, 'app').alive).toBe(true);
    expect(sim.telemetry.failed - failedAtRevival).toBeLessThan(120); // the last second of the outage, then clean
    expect(sim.events.map((event) => event.code)).toEqual(expect.arrayContaining(['NODE_DOWN', 'NODE_UP']));
  });

  it('404s bounce at the server and do not count against availability', () => {
    const wave = flatWave(100, [
      { kind: 'read', share: 0.5, endpoint: 'GET /users' },
      { kind: 'read', share: 0.5, endpoint: 'GET /orders' },
    ]);
    const board = { nodes: [client(), app('app', { routes: [{ endpoint: 'GET /users' }] }), db()], links: level().board.links };
    const sim = createSimulation(level({ board, wave }));
    sim.run();
    const { byClass, availability } = sim.telemetry;
    expect(byClass['4xx'] / (byClass['4xx'] + byClass['2xx'])).toBeCloseTo(0.5, 1);
    expect(availability).toBe(1);

    const strict = createSimulation(level({ board, wave, sla: { ...level().sla, endpoints: ['GET /orders'] } }));
    expect(strict.run().failed).toContain('availability');
  });
});

describe('Simulation: script and control', () => {
  it('a traffic spike multiplies the wave for its window only', () => {
    const chaos = [{ at: 4, type: 'trafficSpike' as const, multiplier: 1.5, durationS: 2, label: 'Lunch rush', boss: true }];
    const sim = createSimulation(level({ chaos }));
    sim.run();
    expect(sim.telemetry.terminal + inFlight(sim)).toBeCloseTo(1000 + 100, 6);
    expect(sim.chaos.fired).toEqual([{ tick: secondsToTicks(4), entry: chaos[0] }]);
  });

  it('player actions apply at their tick: Optimize Code at 0:05 shortens every request after it', () => {
    const sim = createSimulation(level({ wave: flatWave(20) }), { actions: [{ tick: secondsToTicks(5), type: 'optimizeCode', nodeId: 'app' }] });
    while (sim.tick < secondsToTicks(5)) sim.step();
    expect(sim.telemetry.latency.maxMs).toBeCloseTo(30, 6);
    sim.run();
    expect(sim.telemetry.recentLatency.percentile(0.5)).toBeCloseTo(24, 6); // 20 ms -> 14 ms
  });

  it('runs the level length and stops, or stops early in a Meltdown', () => {
    const calm = createSimulation(level());
    calm.run();
    expect([calm.tick, calm.done]).toEqual([secondsToTicks(10), true]);

    const board = { nodes: [client()], links: [] }; // a source wired to nothing: every request is a 503
    const doomed = createSimulation(level({ board, durationS: 60 }));
    const verdict = doomed.run();
    expect(doomed.tick * TICK_MS).toBeLessThan(18_000);
    expect(verdict).toMatchObject({ pass: false, failed: ['availability'], meltdownTick: doomed.tick - 1 });
  });

  it('bills the board every tick, dead or alive', () => {
    const sim = createSimulation(level());
    node(sim, 'app').crash(0);
    expect(sim.run().bill).toBe(140);
  });
});
