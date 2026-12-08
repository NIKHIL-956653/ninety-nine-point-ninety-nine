import { Request, type RequestSpec, type Status } from '../../engine/core/Request';
import type { Simulation } from '../../engine/index';
import type { LevelSpec, LinkSpec, NodeSpec } from '../../levels/schema/LevelSpec';
import type { MixEntry, WaveSpec } from '../../levels/schema/WaveSpec';

/** Shared building blocks for engine tests. Not a test file. */

export const flatWave = (rps: number, mix: MixEntry[] = [{ kind: 'read', share: 1 }]): WaveSpec => ({
  keyframes: [{ t: 0, rps }],
  mix,
});

export const client = (id = 'src', config: Extract<NodeSpec, { type: 'client' }>['config'] = {}): NodeSpec => ({ id, type: 'client', x: 0, y: 0, config });

/** An App Server with random errors off, so latency and counts are exact. */
export const app = (id = 'app', config: Partial<Extract<NodeSpec, { type: 'app-server' }>['config']> = {}): NodeSpec => ({
  id,
  type: 'app-server',
  x: 240,
  y: 0,
  config: { tier: 'S', monthlyCost: 40, errorRate: 0, ...config },
});

export const db = (id = 'db', config: Partial<Extract<NodeSpec, { type: 'sql-db' }>['config']> = {}): NodeSpec => ({
  id,
  type: 'sql-db',
  x: 480,
  y: 0,
  config: { tier: 'S', monthlyCost: 100, errorRate: 0, ...config },
});

/** Client -> App Server S -> SQL S on 2 ms wires, 100 RPS of reads for 10 seconds, a lenient SLA. Override anything. */
export function level(overrides: Partial<LevelSpec> = {}): LevelSpec {
  return {
    id: 'test',
    world: 0,
    title: 'Test bench',
    brief: ['', ''],
    durationS: 10,
    board: {
      nodes: [client(), app(), db()],
      links: [
        { from: 'src', to: 'app' },
        { from: 'app', to: 'db' },
      ],
    },
    toolbox: { nodes: [], actions: [] },
    wave: flatWave(100),
    chaos: [],
    sla: { latency: { percentile: 0.99, maxMs: 1000 }, availability: 0.9, budget: 1000 },
    brokenFailsOn: [],
    solution: { actions: [] },
    ...overrides,
  };
}

let nextId = 1;
/** A request that has not finished. Ids are never multiples of 200, so none is trace-sampled by accident. */
export function request(spec: Partial<RequestSpec> & Partial<Omit<MixEntry, 'kind' | 'share'>> = {}): Request {
  if (nextId % 200 === 0) nextId++;
  const { endpoint, bytes, cpuMs, dbReads, auth, query, fields, scanRows, depth, ...rest } = spec;
  const kind = rest.kind ?? 'read';
  const mix: MixEntry = { kind, share: 1, ...(endpoint !== undefined && { endpoint }), ...(bytes !== undefined && { bytes }), ...(cpuMs !== undefined && { cpuMs }), ...(dbReads !== undefined && { dbReads }), ...(auth && { auth }), ...(query && { query }), ...(fields && { fields }), ...(scanRows && { scanRows }), ...(depth && { depth }) };
  return new Request({ id: nextId++, kind, weight: 1, bornMs: 0, mix, ...rest });
}

/** A request that has already reached `status` after `latencyMs`. */
export function finished(status: Status, latencyMs = 10, spec: Parameters<typeof request>[0] = {}): Request {
  const done = request(spec);
  done.complete(status, done.bornMs + latencyMs);
  return done;
}

type ConfigOf<T extends NodeSpec['type']> = Partial<NonNullable<Extract<NodeSpec, { type: T }>['config']>>;

export const lb = (id = 'lb', config: ConfigOf<'load-balancer'> = {}): NodeSpec => ({ id, type: 'load-balancer', x: 120, y: 0, config: { monthlyCost: 25, ...config } });
export const gpu = (id = 'gpu'): NodeSpec => ({ id, type: 'gpu-worker', x: 480, y: 120, config: { monthlyCost: 400, errorRate: 0 } });
export const gate = (id = 'gate', config: ConfigOf<'auth-gate'> = {}): NodeSpec => ({ id, type: 'auth-gate', x: 120, y: 0, config: { monthlyCost: 20, ...config } });
export const sign = (id: string, ranges: { upTo: number; to: string }[]): NodeSpec => ({ id, type: 'static-router', x: 120, y: 0, config: { monthlyCost: 0, ranges } });

/** `a>b` pairs as 2 ms wires. */
export const wires = (...pairs: string[]): LinkSpec[] => pairs.map((pair) => ({ from: pair.split('>')[0] ?? '', to: pair.split('>')[1] ?? '' }));

/** Plays a simulation to the end. Returns request units by final status (client traffic only) and every event logged. */
export function play(sim: Simulation): { by: (status: Status) => number; kinds: Record<string, number>; events: Simulation['events'] } {
  const counts = new Map<Status, number>();
  const kinds: Record<string, number> = {};
  while (!sim.done) {
    sim.step();
    for (const { request } of sim.frame.ended) {
      if (request.kind === 'probe' || request.status === undefined) continue;
      counts.set(request.status, (counts.get(request.status) ?? 0) + request.weight);
      kinds[request.kind] = (kinds[request.kind] ?? 0) + request.weight;
    }
  }
  return { by: (status) => counts.get(status) ?? 0, kinds, events: sim.events };
}
