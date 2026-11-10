import { describe, expect, it } from 'vitest';
import { Status } from '../../engine/core/Request';
import { Rng } from '../../engine/core/Rng';
import { TICK_MS } from '../../engine/core/Tick';
import { APP_TIERS, AppServerNode, type AppTier } from '../../engine/nodes/AppServerNode';
import type { NodeBase } from '../../engine/nodes/NodeBase';
import { SQL_TIERS, SqlDbNode, type SqlTier } from '../../engine/nodes/SqlDbNode';
import { request } from './fixtures';

const rng = new Rng(1);

/** Offers `perTick` requests of `kind` every tick for `ticks`, stepping the node, and returns what it served. */
function drive(node: NodeBase, perTick: { read?: number; write?: number }, ticks: number) {
  let served = 0;
  for (let tick = 0; tick < ticks; tick++) {
    for (let i = 0; i < (perTick.read ?? 0); i++) node.accept(request({ bornMs: tick * TICK_MS }), tick * TICK_MS);
    for (let i = 0; i < (perTick.write ?? 0); i++) node.accept(request({ kind: 'write', bornMs: tick * TICK_MS }), tick * TICK_MS);
    served += node.step(tick, rng).served.length;
  }
  return served;
}

describe('AppServerNode: tiers and code', () => {
  it('tiers S to 2XL give 200 / 400 / 800 / 1,600 / 3,200 RPS at the 20 ms base', () => {
    const rps = (Object.keys(APP_TIERS) as AppTier[]).map((tier) => new AppServerNode({ id: tier, tier, monthlyCost: 0 }).maxRPS);
    expect(rps).toEqual([200, 400, 800, 1600, 3200]);
  });

  it('defaults to tier S, and a custom pool has no tier', () => {
    expect(new AppServerNode({ id: 'a', monthlyCost: 40 })).toMatchObject({ tier: 'S', maxRPS: 200, type: 'app-server' });
    const legacy = new AppServerNode({ id: 'counter', workerThreads: 1, baseLatencyMs: 500, monthlyCost: 30 });
    expect(legacy.tier).toBeUndefined();
    expect(legacy.maxRPS).toBe(2);
  });

  it('Optimize Code: 500 -> 350 -> 245 -> 172 ms, 5.8 RPS, then no uses left', () => {
    const counter = new AppServerNode({ id: 'counter', workerThreads: 1, baseLatencyMs: 500, monthlyCost: 30 });
    const steps = [1, 2, 3].map(() => (counter.optimizeCode(), counter.capacity.serviceMs));
    expect(steps.map((ms) => ms.toFixed(1))).toEqual(['350.0', '245.0', '171.5']);
    expect(counter.maxRPS).toBeCloseTo(5.83, 2);
    expect(counter.optimizationsLeft).toBe(0);
    expect(counter.optimizeCode()).toBe(false);
    expect(counter.capacity.serviceMs).toBeCloseTo(171.5, 6);
  });

  it('a tier change restarts the instance: the queue is lost as 503s and it serves nothing for 5 s', () => {
    const server = new AppServerNode({ id: 'a', tier: 'S', monthlyCost: 40, errorRate: 0 });
    const queued = request({ weight: 100 });
    server.accept(queued, 0);
    expect(server.setTier('L', 160, 0)).toEqual([queued]);
    expect(queued.status).toBe(Status.Unavailable);
    expect(server).toMatchObject({ tier: 'L', monthlyCost: 160, alive: false });
    expect(server.accept(request(), 100)).toBe(false);
    server.step(99, rng);
    expect(server.alive).toBe(false);
    server.step(100, rng);
    expect(server).toMatchObject({ alive: true, maxRPS: 800 });
    expect(server.queue.maxSize).toBe(800);
  });
});

describe('AppServerNode: route table', () => {
  const server = () =>
    new AppServerNode({ id: 'api', monthlyCost: 40, errorRate: 0, routes: [{ endpoint: 'GET /users' }, { endpoint: 'GET /health', downstream: false }] });

  it('handles an endpoint it has a route for', () => {
    const api = server();
    const r = request({ endpoint: 'GET /users' });
    expect(api.accept(r, 0)).toBe(true);
    expect(r.terminal).toBe(false);
    expect(api.queue.length).toBe(1);
  });

  it('404 for an unknown path, 405 for a known path with the wrong method, both answered at the door', () => {
    const api = server();
    const missing = request({ endpoint: 'DELETE /orders/{id}' });
    const wrongMethod = request({ endpoint: 'POST /users' });
    expect(api.accept(missing, 5)).toBe(true);
    expect(api.accept(wrongMethod, 5)).toBe(true);
    expect([missing.status, wrongMethod.status]).toEqual([Status.NotFound, Status.MethodNotAllowed]);
    expect(missing.latencyMs).toBe(5);
    expect(api.queue.length).toBe(0);
  });

  it('bounces cost no capacity: a 404 storm leaves rho at zero', () => {
    const api = server();
    for (let tick = 0; tick < 100; tick++) {
      for (let i = 0; i < 50; i++) api.accept(request({ endpoint: 'GET /nope' }), tick * TICK_MS);
      api.step(tick, rng);
    }
    expect(api.rho).toBe(0);
  });

  it('with no route table, or no endpoint label, everything is handled', () => {
    const open = new AppServerNode({ id: 'open', monthlyCost: 40 });
    const labelled = request({ endpoint: 'GET /anything' });
    open.accept(labelled, 0);
    expect(labelled.terminal).toBe(false);
    const unlabelled = request();
    server().accept(unlabelled, 0);
    expect(unlabelled.terminal).toBe(false);
  });

  it('routes a handled request to its downstream dependency unless the handler answers alone', () => {
    const api = server();
    expect(api.route(request({ endpoint: 'GET /users' }))).toBeUndefined(); // wired to nothing: it answers
    api.rewire([{ id: 'db', type: 'sql-db' }]);
    expect(api.route(request({ endpoint: 'GET /users' }))).toBe('db');
    expect(api.route(request({ endpoint: 'GET /health' }))).toBeUndefined();
    expect(api.route(request({ kind: 'probe' }))).toBeUndefined(); // a health probe is answered by the server itself
  });
});

describe('SqlDbNode', () => {
  const sql = (tier: SqlTier = 'S') => new SqlDbNode({ id: 'ledger', tier, monthlyCost: 100, errorRate: 0 });

  it('tier read ceilings are 500 / 1,000 / 2,000 / 4,000 RPS at the 2 ms base', () => {
    const tiers = Object.keys(SQL_TIERS) as SqlTier[];
    expect(tiers.map((tier) => sql(tier).maxRPS)).toEqual([500, 1000, 2000, 4000]);
    expect(tiers.map((tier) => sql(tier).writeRps)).toEqual([150, 300, 600, 1200]);
    expect(sql()).toMatchObject({ type: 'sql-db', tier: 'S' });
    expect(sql().capacity.curve.kappa).toBe(0.8);
  });

  it('an idle read takes 2 ms; an idle write takes 1000 / 150 = 6.67 ms', () => {
    const [read, write] = [request(), request({ kind: 'write' })];
    const [a, b] = [sql(), sql()];
    a.accept(read, 0);
    b.accept(write, 0);
    expect(a.step(0, rng).served[0]?.exitMs).toBeCloseTo(2, 9);
    expect(b.step(0, rng).served[0]?.exitMs).toBeCloseTo(1000 / 150, 9);
  });

  it('reads and writes share one disk: rho = reads / C_r + writes / C_w', () => {
    const readsOnly = sql();
    drive(readsOnly, { read: 10 }, 200); // 200 reads/s
    expect(readsOnly.rho).toBeCloseTo(200 / 500, 3);

    const writesOnly = sql();
    drive(writesOnly, { write: 3 }, 200); // 60 writes/s
    expect(writesOnly.rho).toBeCloseTo(60 / 150, 3);

    const mixed = sql();
    drive(mixed, { read: 10, write: 3 }, 200);
    expect(mixed.rho).toBeCloseTo(200 / 500 + 60 / 150, 3);
  });

  it('sustains its write ceiling and no more: 150 writes/s on tier S', () => {
    const steady = new SqlDbNode({ id: 'ledger', monthlyCost: 100, errorRate: 0, degradationCurve: { knee: 0.8, kappa: 0 }, maxQueueSize: 1e9 });
    expect(drive(steady, { write: 10 }, 400)).toBeCloseTo(150 * 20, -1); // offered 200/s for 20 s
  });

  it('a tier upgrade applies live', () => {
    const ledger = sql();
    ledger.setTier('L', 400);
    expect(ledger).toMatchObject({ tier: 'L', maxRPS: 2000, writeRps: 600, monthlyCost: 400, alive: true });
  });

  it('a full disk fails writes with 500 at the door and keeps serving reads', () => {
    const ledger = sql();
    ledger.disk = 1;
    const [write, read] = [request({ kind: 'write' }), request()];
    expect(ledger.accept(write, 7)).toBe(true);
    expect(write.status).toBe(Status.ServerError);
    ledger.accept(read, 7);
    expect(ledger.step(0, rng).served.map((s) => s.request)).toEqual([read]);
  });
});
