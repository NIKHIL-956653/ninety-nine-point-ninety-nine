import { describe, expect, it } from 'vitest';
import { Status } from '../../engine/core/Request';
import { createSimulation } from '../../engine/index';
import type { SqlDbNode } from '../../engine/nodes/SqlDbNode';
import type { ChaosEntry, LevelSpec } from '../../levels/schema/LevelSpec';
import type { MixEntry } from '../../levels/schema/WaveSpec';
import { app, client, db, flatWave, gate, gpu, lb, level, play, wires } from './fixtures';

const rho = (sim: ReturnType<typeof createSimulation>, id: string): number => sim.topology.nodes.get(id)?.rho ?? NaN;
const run = (spec: LevelSpec, options?: Parameters<typeof createSimulation>[1]) => {
  const sim = createSimulation(spec, options);
  return { sim, ...play(sim), verdict: sim.verdict() };
};

describe('compute-heavy work: CPU, GPU and Parallelize', () => {
  const filter: MixEntry = { kind: 'write', share: 1, endpoint: 'POST /filter', cpuMs: 400, dbReads: 0 };
  const board = (withGpu: boolean, parallelize = false) => ({
    nodes: [client(), app('app', { tier: 'M', parallelize }), ...(withGpu ? [gpu()] : [])],
    links: wires('src>app', ...(withGpu ? ['app>gpu'] : [])),
  });

  it('a 400 ms job holds a worker for 400 ms: 10 a second fills half of an 8-worker server', () => {
    const { sim } = run(level({ board: board(false), wave: flatWave(10, [filter]) }));
    expect(rho(sim, 'app')).toBeCloseTo((10 * 0.4) / 8, 1);
    expect(sim.telemetry.latency.meanMs).toBeCloseTo(2 + 400 + 2, 6);
  });

  it('30 a second need 12 workers and the server has 8: it drops', () => {
    const { by } = run(level({ board: board(false), wave: flatWave(30, [filter]), durationS: 30 }));
    expect(by(Status.Unavailable)).toBeGreaterThan(50);
  });

  it('a GPU Worker takes the job in 40 ms and the server only passes it along', () => {
    const { sim, by } = run(level({ board: board(true), wave: flatWave(30, [filter]), durationS: 30 }));
    expect(by(Status.Unavailable)).toBe(0);
    expect(rho(sim, 'app')).toBeCloseTo(30 / 400, 1);
    expect(rho(sim, 'gpu')).toBeCloseTo(30 / 600, 1);
    expect(sim.telemetry.latency.meanMs).toBeCloseTo(2 + 20 + 2 + 40 + 2 + 2, 6);
  });

  it('Parallelize cuts the wait to a quarter and frees no capacity', () => {
    const { sim } = run(level({ board: board(false, true), wave: flatWave(10, [filter]) }));
    expect(sim.telemetry.latency.meanMs).toBeCloseTo(2 + 100 + 2, 6);
    expect(rho(sim, 'app')).toBeCloseTo((10 * 0.4) / 8, 1);
  });
});

describe('data-heavy work: reads per request and the index', () => {
  const feed: MixEntry = { kind: 'read', share: 1, endpoint: 'GET /feed', dbReads: 2 };
  const spec = level({ wave: flatWave(100, [feed]) });

  it('a handler that reads twice costs the database twice', () => {
    const { sim } = run(spec);
    expect(rho(sim, 'db')).toBeCloseTo(200 / 500, 1);
    expect(sim.telemetry.latency.meanMs).toBeCloseTo(8 + 20 + 4, 6);
  });

  it('Add Index: each read costs 0.4 of what it did, so the same disk does 2.5 times the reads', () => {
    const { sim } = run(spec, { actions: [{ tick: 0, type: 'addIndex', nodeId: 'db' }] });
    expect(rho(sim, 'db')).toBeCloseTo(80 / 500, 1);
    expect(sim.telemetry.latency.meanMs).toBeCloseTo(8 + 20 + 1.6, 6);
    expect((sim.topology.nodes.get('db') as SqlDbNode).readRps).toBe(1250);
  });
});

describe('one dataset in two stores drifts apart', () => {
  const mix: MixEntry[] = [{ kind: 'read', share: 0.7 }, { kind: 'write', share: 0.3 }];
  const front = [client('src', { keys: { count: 50 } }), lb(), app('a'), app('b')];
  const sla = { latency: { percentile: 0.99, maxMs: 1000 }, availability: 0.9, budget: 1000, integrity: { inconsistentReads: 0, doubleSpends: 0 } };

  it('two ledgers: reads and withdrawals land on a copy that is behind, and the SLA fails on integrity', () => {
    const board = { nodes: [...front, db('d1', { dataset: 'ledger' }), db('d2', { dataset: 'ledger' })], links: wires('src>lb', 'lb>a', 'lb>b', 'a>d1', 'b>d2') };
    const { sim, verdict, events } = run(level({ board, wave: flatWave(100, mix), sla }));
    expect(sim.telemetry.counters.get('inconsistentReads')).toBeGreaterThan(100);
    expect(sim.telemetry.counters.get('doubleSpends')).toBeGreaterThan(30);
    expect(verdict.failed).toEqual(['integrity']);
    expect(events.some((event) => event.code === 'INTEGRITY')).toBe(true);
  });

  it('one ledger: nothing can be behind', () => {
    const board = { nodes: [...front, db('d', { dataset: 'ledger' })], links: wires('src>lb', 'lb>a', 'lb>b', 'a>d', 'b>d') };
    const { sim, verdict } = run(level({ board, wave: flatWave(100, mix), sla }));
    expect(sim.telemetry.counters.get('inconsistentReads') ?? 0).toBe(0);
    expect(sim.telemetry.counters.get('doubleSpends') ?? 0).toBe(0);
    expect(verdict.pass).toBe(true);
  });
});

describe('answered at the door: 401, 403, 404, 405', () => {
  it('the Auth Gate bounces the signed-out with 401 and the non-admin with 403, and the server never sees them', () => {
    const mix: MixEntry[] = [
      { kind: 'read', share: 0.5, endpoint: 'GET /cart', auth: 'user' },
      { kind: 'read', share: 0.25, endpoint: 'GET /cart', auth: 'none' },
      { kind: 'read', share: 0.25, endpoint: 'GET /admin', auth: 'user' },
    ];
    const board = { nodes: [client(), gate('gate', { adminOnly: ['GET /admin'] }), app(), db()], links: wires('src>gate', 'gate>app', 'app>db') };
    const { sim, by, verdict } = run(level({ board, wave: flatWave(100, mix), durationS: 20 }));
    expect(by(Status.Unauthorized) / 2000).toBeCloseTo(0.25, 1);
    expect(by(Status.Forbidden) / 2000).toBeCloseTo(0.25, 1);
    expect(rho(sim, 'app')).toBeCloseTo(50 / 200, 1);
    expect(verdict.availability).toBe(1); // a 4xx is the caller's fault, unless the contract says the endpoint must work
  });

  it('no route is a 404, a known path with the wrong method is a 405, and both fail a contract that lists them', () => {
    const mix: MixEntry[] = [
      { kind: 'read', share: 0.5, endpoint: 'GET /cart' },
      { kind: 'read', share: 0.3, endpoint: 'GET /track' },
      { kind: 'write', share: 0.2, endpoint: 'POST /cart' },
    ];
    const board = { nodes: [client(), app('app', { routes: [{ endpoint: 'GET /cart' }] }), db()], links: wires('src>app', 'app>db') };
    const sla = { latency: { percentile: 0.99, maxMs: 1000 }, availability: 0.9, budget: 1000, endpoints: ['GET /cart', 'GET /track'] };
    const { by, verdict } = run(level({ board, wave: flatWave(100, mix), sla, durationS: 20 }));
    expect(by(Status.NotFound) / 2000).toBeCloseTo(0.3, 1);
    expect(by(Status.MethodNotAllowed) / 2000).toBeCloseTo(0.2, 1);
    expect(verdict.availability).toBeCloseTo(0.7, 1); // the 404s count, the 405s on an unlisted endpoint do not
    expect(verdict.failed).toContain('availability');
  });
});

describe('wires and tiers', () => {
  it('counts plain-HTTP wires, and an SLA that wants none fails until every wire is encrypted', () => {
    const sla = { latency: { percentile: 0.99, maxMs: 1000 }, availability: 0.9, budget: 1000, integrity: { plaintextWires: 0 } };
    const plain = run(level({ sla }));
    expect(plain.sim.telemetry.counters.get('plaintextWires')).toBe(2);
    expect(plain.verdict.failed).toEqual(['integrity']);

    const links = wires('src>app', 'app>db').map((link) => ({ ...link, tls: true }));
    const sealed = run(level({ sla, board: { nodes: [client(), app(), db()], links } }));
    expect(sealed.sim.telemetry.counters.get('plaintextWires')).toBe(0);
    expect(sealed.verdict.pass).toBe(true);
  });

  it('a tier change mid-run restarts the server for 5 s, and the bill is weighted by time at each price', () => {
    const { by, verdict, sim } = run(level({ wave: flatWave(100) }), { actions: [{ tick: 40, type: 'setTier', nodeId: 'app', tier: 'M', monthlyCost: 80 }] });
    expect(by(Status.Unavailable)).toBeGreaterThan(490); // 100 RPS for the 5 s it was down
    expect(by(Status.Unavailable)).toBeLessThan(510);
    expect(sim.topology.nodes.get('app')?.maxRPS).toBe(400);
    expect(verdict.bill).toBeCloseTo(100 + 40 * 0.2 + 80 * 0.8, 6);
  });
});

describe('chaos events', () => {
  const three = (chaos: ChaosEntry[]) =>
    level({ board: { nodes: [client(), lb(), app('a'), app('b'), app('c'), db()], links: wires('src>lb', 'lb>a', 'lb>b', 'lb>c', 'a>db', 'b>db', 'c>db') }, chaos });
  const downed = (chaos: ChaosEntry) => run(three([chaos])).events.filter((event) => event.code === 'NODE_DOWN').map((event) => event.nodeId);
  const timing = { at: 2, durationS: 4, label: 'x' };

  it('nodeCrash picks its victim by id, or by type and position on the board as the player built it', () => {
    expect(downed({ ...timing, type: 'nodeCrash', target: 'c' })).toEqual(['c']);
    expect(downed({ ...timing, type: 'nodeCrash', ofType: 'app-server', nth: 1 })).toEqual(['b']);
    expect(downed({ ...timing, type: 'nodeCrash', ofType: 'app-server', nth: 4 })).toEqual(['b']); // wraps: there is always a victim
    expect(downed({ ...timing, type: 'nodeCrash', ofType: 'gpu-worker' })).toEqual([]);
  });

  it('mixShift replaces the mix and scales the rate for its window, then hands both back', () => {
    const shift: ChaosEntry = { ...timing, type: 'mixShift', multiplier: 2, mix: [{ kind: 'write', share: 1 }] };
    const { kinds } = run(three([shift]));
    expect(kinds.write).toBeGreaterThan(780); // 200 RPS of writes for 4 s
    expect(kinds.write).toBeLessThan(820);
    expect(kinds.read).toBeGreaterThan(580); // 100 RPS of reads for the other 6 s
    expect(kinds.read).toBeLessThan(620);
  });

  it('keySurge multiplies the arrivals for a key range and raises the total to match', () => {
    const surge: ChaosEntry = { ...timing, type: 'keySurge', firstKey: 2, lastKey: 2, multiplier: 3 };
    const spec = three([surge]);
    spec.board.nodes[0] = client('src', { keys: { weights: [3, 1] } });
    const { sim } = run(spec);
    // 100 RPS for 10 s, plus 25 RPS of key 2 tripled (+50 RPS) for 4 s
    expect(sim.telemetry.terminal).toBeGreaterThan(1180);
    expect(sim.telemetry.terminal).toBeLessThanOrEqual(1200);
  });
});
