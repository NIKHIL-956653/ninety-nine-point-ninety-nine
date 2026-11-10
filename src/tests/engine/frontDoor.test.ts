import { describe, expect, it } from 'vitest';
import { PEAK_WIRE_UTILIZATION } from '../../engine/core/Simulation';
import { type Simulation, createSimulation } from '../../engine/index';
import type { ClientNode } from '../../engine/nodes/ClientNode';
import type { Route } from '../../engine/nodes/AppServerNode';
import type { LevelSpec } from '../../levels/schema/LevelSpec';
import type { MixEntry } from '../../levels/schema/WaveSpec';
import { Status } from '../../engine/core/Request';
import { keysBoard, keysInTheUrl } from '../../levels/worlds/w1-front-door/L1_6_KeysInTheUrl';
import { statusCodes } from '../../levels/worlds/w1-front-door/L1_7_StatusCodes';
import { app, client, db, flatWave, level, play, wires } from './fixtures';

const counter = (sim: Simulation, name: string): number => sim.telemetry.counters.get(name) ?? 0;
const run = (spec: LevelSpec, options?: Parameters<typeof createSimulation>[1]) => {
  const sim = createSimulation(spec, options);
  return { sim, ...play(sim), verdict: sim.verdict() };
};

describe('route table: 404, 405, 400 at the door', () => {
  const mix: MixEntry[] = [
    { kind: 'read', share: 0.4, endpoint: 'GET /users' },
    { kind: 'write', share: 0.3, endpoint: 'POST /users', contentType: 'form' },
    { kind: 'write', share: 0.3, endpoint: 'PATCH /users/{id}', partial: true },
  ];
  const bench = (routes: Route[], accepts?: ('json' | 'form')[]) =>
    level({ board: { nodes: [client(), app('app', { routes, ...(accepts && { accepts }) }), db()], links: wires('src>app', 'app>db') }, wave: flatWave(100, mix), durationS: 20 });

  it('a missing path is 404, a known path with another method is 405, a body the handler cannot read is 400', () => {
    const { by } = run(bench([{ endpoint: 'GET /users' }, { endpoint: 'POST /users' }], ['json']));
    expect(by(Status.NotFound) / 2000).toBeCloseTo(0.3, 1); // PATCH /users/{id}: no such path
    expect(by(Status.BadRequest) / 2000).toBeCloseTo(0.3, 1); // POST with a form body into a json-only handler
    expect(by(Status.Ok) / 2000).toBeCloseTo(0.4, 1);
    const { by: fixed } = run(bench([{ endpoint: 'GET /users' }, { endpoint: 'POST /users' }, { endpoint: 'PATCH /users/{id}' }], ['json', 'form']));
    expect(fixed(Status.Ok)).toBeGreaterThan(1990);
  });

  it('PUT replaces: a partial body nulls the rest and counts a corrupt record; PATCH merges; reject-partial answers 400', () => {
    const partial: MixEntry[] = [{ kind: 'write', share: 1, endpoint: 'PUT /users/{id}', partial: true }];
    const spec = (semantics?: 'replace' | 'merge' | 'reject-partial') =>
      level({ board: { nodes: [client(), app('app', { routes: [{ endpoint: 'PUT /users/{id}', ...(semantics && { semantics }) }] }), db()], links: wires('src>app', 'app>db') }, wave: flatWave(50, partial) });
    expect(counter(run(spec()).sim, 'corruptRecords')).toBeGreaterThan(490);
    expect(counter(run(spec('merge')).sim, 'corruptRecords')).toBe(0);
    const rejected = run(spec('reject-partial'));
    expect(rejected.by(Status.BadRequest)).toBeGreaterThan(490);
    expect(counter(rejected.sim, 'corruptRecords')).toBe(0);
  });

  it('the source can send partial updates as PATCH instead', () => {
    const partial: MixEntry[] = [{ kind: 'write', share: 1, endpoint: 'PUT /users/{id}', partial: true }];
    const board = { nodes: [client('src', { frontDoor: { patchForPartial: true } }), app('app', { routes: [{ endpoint: 'PATCH /users/{id}' }] }), db()], links: wires('src>app', 'app>db') };
    const { by, sim } = run(level({ board, wave: flatWave(50, partial) }));
    expect(by(Status.Ok)).toBeGreaterThan(490);
    expect(counter(sim, 'corruptRecords')).toBe(0);
  });

  it('a 200 on an endpoint that required a role nobody checked is counted; a gate in front stops it', () => {
    const mix: MixEntry[] = [
      { kind: 'read', share: 0.5, endpoint: 'GET /admin', auth: 'user' },
      { kind: 'read', share: 0.5, endpoint: 'GET /admin', auth: 'admin' },
    ];
    const routes = [{ endpoint: 'GET /admin', requires: 'admin' as const }];
    const open = run(level({ board: { nodes: [client(), app('app', { routes }), db()], links: wires('src>app', 'app>db') }, wave: flatWave(100, mix) }));
    expect(counter(open.sim, 'unauthorizedAccess') / 1000).toBeCloseTo(0.5, 1);
    const gate = { id: 'gate', type: 'auth-gate' as const, x: 100, y: 0, config: { monthlyCost: 20, adminOnly: ['GET /admin'] } };
    const gated = run(level({ board: { nodes: [client(), gate, app('app', { routes }), db()], links: wires('src>gate', 'gate>app', 'app>db') }, wave: flatWave(100, mix) }));
    expect(counter(gated.sim, 'unauthorizedAccess')).toBe(0);
    expect(gated.by(Status.Forbidden) / 1000).toBeCloseTo(0.5, 1);
  });
});

describe('payload on the wire (level 1.5)', () => {
  const big: MixEntry[] = [{ kind: 'read', share: 1, endpoint: 'GET /users' }];
  const bench = (pageSize?: number) =>
    level({
      board: { nodes: [client(), app('app', { tier: 'M', routes: [{ endpoint: 'GET /users', rows: 50_000, ...(pageSize && { pageSize }) }] }), db('db', { tier: 'XL' })], links: wires('src>app', 'app>db') },
      wave: flatWave(60, big),
      durationS: 20,
    });

  it('a 5 MB response takes 40 ms of a gigabit wire; sixty a second is 2.4 s of wire per second and the pipe backs up', () => {
    const { sim, by } = run(bench());
    expect(counter(sim, PEAK_WIRE_UTILIZATION)).toBeGreaterThan(200);
    expect(by(Status.Timeout)).toBeGreaterThan(200);
    expect(sim.topology.nodes.get('db')?.rho).toBeGreaterThan(0.1); // ten reads a request
  });

  it('fifty rows a page: 5 KB responses, an idle wire and a database doing one read a request', () => {
    const { sim, by } = run(bench(50));
    expect(counter(sim, PEAK_WIRE_UTILIZATION)).toBeLessThan(10);
    expect(by(Status.Timeout)).toBe(0);
    expect(sim.telemetry.latency.meanMs).toBeLessThan(32); // 5 KB is 0.04 ms of wire
  });
});

describe('redirects (level 1.7)', () => {
  const legacy = (permanent: boolean) => ({ id: 'legacy', type: 'app-server' as const, x: 120, y: 0, config: { monthlyCost: 40, errorRate: 0, workerThreads: 2, baseLatencyMs: 5, redirect: { to: 'app', permanent } } });
  const bench = (permanent: boolean) =>
    level({ board: { nodes: [client('src', { users: 100 }), legacy(permanent), app('app', { tier: 'M' }), db()], links: wires('src>legacy', 'src>app', 'app>db') }, wave: flatWave(300), durationS: 20 });

  it('302: every request bounces off the old address, and the old box takes the whole load', () => {
    const { sim, by } = run(bench(false));
    expect(sim.topology.nodes.get('legacy')?.rho).toBeGreaterThan(0.7);
    expect(by(Status.Ok)).toBeGreaterThan(5000);
    expect(sim.telemetry.latency.meanMs).toBeGreaterThan(2 + 5 + 2 + 2 + 20 + 2 + 2 + 2 + 2);
  });

  it('301: each user bounces once and goes straight to the new address after', () => {
    const { sim } = run(bench(true));
    expect(sim.topology.nodes.get('legacy')?.rho).toBeLessThan(0.05);
    expect(sim.telemetry.latency.meanMs).toBeLessThan(40);
  });
});

describe('secrets, sinks and attackers (levels 1.6, 1.7)', () => {
  const short = (board: LevelSpec['board'], chaos = keysInTheUrl.chaos): LevelSpec => ({ ...keysInTheUrl, durationS: 40, board, chaos: chaos.map((entry) => ({ ...entry, at: 10, durationS: 20 })) });

  it('credentials in the URL are copied by the history, the proxy log and the server log; the attacker uses them', () => {
    const { sim } = run(short(keysBoard('url', true)));
    expect(counter(sim, 'leakedCredentials')).toBeGreaterThan(3 * 0.2 * 200 * 35);
    expect(counter(sim, 'takeovers')).toBeGreaterThan(500);
  });

  it('credentials in the body leak only to a sniffer, only on a plain wire, only while it is on', () => {
    const plain = run(short(keysBoard('body', false)));
    expect(counter(plain.sim, 'leakedCredentials')).toBeGreaterThan(0.2 * 200 * 18);
    expect(counter(plain.sim, 'leakedCredentials')).toBeLessThan(0.2 * 200 * 22);
    const sealed = run(short(keysBoard('body', true)));
    expect(counter(sealed.sim, 'leakedCredentials')).toBe(0);
    expect(counter(sealed.sim, 'takeovers')).toBe(0);
    expect(sealed.verdict.pass).toBe(true);
  });

  it('bots are counted, not scored: a takeover is a 200 for the attacker and no entry in the availability', () => {
    const { sim } = run(short(keysBoard('url', false)));
    const attacker = sim.topology.clients.get('attacker') as ClientNode;
    expect(attacker.attacker?.counter).toBe('takeovers');
    expect(sim.telemetry.availability).toBeGreaterThan(0.999);
  });

  it('a detailed 500 body names the database; the scanner reads it and bots hammer the database directly', () => {
    const spec: LevelSpec = { ...statusCodes, durationS: 40, chaos: statusCodes.chaos.map((entry) => ({ ...entry, at: 5, durationS: 30 })) };
    const detailed = run(spec);
    expect(counter(detailed.sim, 'leakedHostnames')).toBeGreaterThan(100);
    expect(counter(detailed.sim, 'dbBotHits')).toBeGreaterThan(100);
    const fixed = run({ ...spec, board: statusCodes.solution.board ?? spec.board });
    expect(counter(fixed.sim, 'leakedHostnames')).toBe(0);
    expect(counter(fixed.sim, 'dbBotHits')).toBe(0);
    expect(counter(fixed.sim, 'unauthorizedAccess')).toBe(0);
  });
});

describe('live settings', () => {
  it('a reconfigure action changes a route table mid-run with no restart', () => {
    const mix: MixEntry[] = [{ kind: 'read', share: 1, endpoint: 'GET /new' }];
    const spec = level({ board: { nodes: [client(), app('app', { routes: [{ endpoint: 'GET /old' }] }), db()], links: wires('src>app', 'app>db') }, wave: flatWave(100, mix) });
    const { by } = run(spec, { actions: [{ tick: 100, type: 'reconfigure', nodeId: 'app', patch: { routes: [{ endpoint: 'GET /new' }] } }] });
    expect(by(Status.NotFound)).toBeGreaterThan(490);
    expect(by(Status.NotFound)).toBeLessThan(510);
    expect(by(Status.Ok)).toBeGreaterThan(490);
  });
});
