import { describe, expect, it } from 'vitest';
import { HopRouter } from '../../engine/core/HopRouter';
import { type Request, Status } from '../../engine/core/Request';
import { Rng } from '../../engine/core/Rng';
import { LOCAL_LINK_MS, Topology } from '../../engine/core/Topology';
import type { BoardSpec } from '../../levels/schema/LevelSpec';
import { app, client, db, flatWave, request } from './fixtures';

const board: BoardSpec = {
  nodes: [client('src'), db('db'), app('app')], // the database is listed before the server on purpose
  links: [
    { from: 'src', to: 'app' },
    { from: 'app', to: 'db', latencyMs: 5 },
  ],
};
const build = (spec: BoardSpec = board): Topology => Topology.fromBoard(spec, flatWave(10));
const reason = (topology: Topology, from: string, to: string): string => {
  const check = topology.canConnect(from, to);
  return check.ok ? 'ok' : check.reason;
};

describe('Topology', () => {
  it('builds sources and queueing nodes from a board', () => {
    const topology = build();
    expect([...topology.clients.keys()]).toEqual(['src']);
    expect([...topology.nodes.keys()]).toEqual(['db', 'app']);
    expect(topology.nodes.get('app')?.type).toBe('app-server');
    expect(topology.positions.get('app')).toEqual({ x: 240, y: 0, label: undefined });
    expect(topology.outgoing('src')).toEqual(['app']);
    expect(topology.outgoing('db')).toEqual([]);
  });

  it('orders nodes upstream first, whatever order they were placed in', () => {
    expect(build().order).toEqual(['app', 'db']);
  });

  it('wires are 2 ms by default, and payload adds transit time when bandwidth is set', () => {
    const topology = build();
    expect(topology.transit('src', 'app', 0, 0)).toBe(LOCAL_LINK_MS);
    expect(topology.transit('app', 'db', 0, 0)).toBe(5);
    expect(topology.transit('db', 'app', 0, 0)).toBe(5); // the response rides the same wire back
    topology.addNode(app('big'));
    topology.connect({ from: 'src', to: 'big', latencyMs: 80, bandwidthMbps: 100 });
    expect(topology.transit('src', 'big', 5_000_000, 0)).toBeCloseTo(80 + 400, 9); // 5 MB at 100 Mbit/s
    expect(topology.transit('src', 'big', 5_000_000, 0)).toBeCloseTo(80 + 800, 9); // the pipe is busy: the second one queues behind the first
  });

  it('refuses illegal wires, each with its reason', () => {
    const topology = build();
    expect(reason(topology, 'app', 'ghost')).toMatch(/on the board/);
    expect(reason(topology, 'app', 'app')).toMatch(/itself/);
    expect(reason(topology, 'app', 'src')).toMatch(/only send/);
    expect(reason(topology, 'db', 'app')).toMatch(/no output port/);
    expect(reason(topology, 'src', 'app')).toMatch(/already wired/);
    topology.addNode(app('app2'));
    topology.connect({ from: 'app', to: 'app2' });
    expect(reason(topology, 'app2', 'app')).toMatch(/loop/);
    expect(reason(topology, 'app2', 'db')).toBe('ok');
    expect(() => topology.connect({ from: 'db', to: 'app' })).toThrow(/no output port/);
    expect(() => topology.addNode(app('app'))).toThrow(/duplicate/);
  });

  it('removing a node removes its wires, and every change bumps the version', () => {
    const topology = build();
    const before = topology.version;
    topology.removeNode('app');
    expect(topology.links).toEqual([]);
    expect(topology.order).toEqual(['db']);
    expect(topology.version).toBe(before + 1);
    topology.disconnect('src', 'app'); // already gone: no change
    expect(topology.version).toBe(before + 1);
  });
});

describe('HopRouter', () => {
  function bench(spec: BoardSpec = board) {
    const topology = build(spec);
    const done: Request[] = [];
    const router = new HopRouter(topology, { terminal: (r) => done.push(r) });
    const node = (id: string) => {
      const found = topology.nodes.get(id);
      if (!found) throw new Error(`no node ${id}`);
      return found;
    };
    return { topology, router, done, node };
  }

  it('carries a request forward wire by wire, then the response back the same way', () => {
    const { router, done, node } = bench();
    const r = request({ bornMs: 0 });
    router.send('src', r, 0);
    expect(router.transits).toMatchObject([{ from: 'src', to: 'app', departMs: 0, atMs: 2, response: false }]);

    router.deliver(node('app'), 50);
    const [served] = node('app').step(0, new Rng(1)).served;
    router.send('app', r, served?.exitMs ?? NaN); // 2 + 20
    router.deliver(node('db'), 50);
    const [answered] = node('db').step(0, new Rng(1)).served;
    router.send('db', r, answered?.exitMs ?? NaN); // 22 + 5 + 2 = 29: nothing downstream, so it answers
    expect(router.transits).toMatchObject([{ from: 'db', to: 'app', departMs: 29, atMs: 34, response: true }]);

    router.returnResponses(50);
    expect(done).toEqual([r]);
    expect(r).toMatchObject({ status: Status.Ok, latencyMs: 36 });
    expect(router.transits).toEqual([]);
  });

  it('holds a particle on its wire until the tick in which it lands', () => {
    const { router, node } = bench();
    router.send('src', request(), 49); // lands at 51 ms
    router.deliver(node('app'), 50);
    expect(node('app').queue.length).toBe(0);
    router.deliver(node('app'), 100);
    expect(node('app').queue.length).toBe(1);
  });

  it('a full or dead node answers 503 at its edge', () => {
    const { router, done, node } = bench();
    node('app').crash(0);
    const r = request();
    router.send('src', r, 0);
    router.deliver(node('app'), 50);
    expect(done).toEqual([r]);
    expect(r).toMatchObject({ status: Status.Unavailable, latencyMs: 2 });
  });

  it('drops a request whose client gave up while it was on the wire', () => {
    const { router, done, node } = bench();
    const r = request({ timeoutMs: 1 });
    router.send('src', r, 0);
    r.expire(1.5);
    router.deliver(node('app'), 50);
    expect(node('app').queue.length).toBe(0);
    expect(done).toEqual([]); // the client already recorded the 504
  });

  it('an answer that lands after the deadline is a 504, not a 200', () => {
    const { router, done, node } = bench();
    const r = request({ timeoutMs: 30 });
    router.send('src', r, 0);
    router.deliver(node('app'), 50);
    router.send('app', r, node('app').step(0, new Rng(1)).served[0]?.exitMs ?? NaN);
    router.deliver(node('db'), 50);
    router.send('db', r, node('db').step(0, new Rng(1)).served[0]?.exitMs ?? NaN);
    router.returnResponses(50); // would arrive at 36 ms
    expect(done).toEqual([r]);
    expect(r).toMatchObject({ status: Status.Timeout, latencyMs: 30 });
  });

  it('a standby takes a dead node’s traffic', () => {
    const { topology, router, node } = bench({ nodes: [client('src'), app('app'), app('standby')], links: [{ from: 'src', to: 'app' }] });
    router.failover.set('app', 'standby');
    node('app').crash(0);
    const r = request();
    router.send('src', r, 0);
    router.deliver(node('app'), 50);
    expect(r.terminal).toBe(false);
    expect(r.nodeId).toBe('standby');
    expect(topology.nodes.get('standby')?.queue.length).toBe(1);
  });

  it('a source wired to nothing gets a 503', () => {
    const { router, done } = bench({ nodes: [client('src')], links: [] });
    const r = request();
    router.send('src', r, 10);
    expect(done).toEqual([r]);
    expect(r.status).toBe(Status.Unavailable);
  });
});
