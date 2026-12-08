import { describe, expect, it } from 'vitest';
import { createSimulation } from '../../engine/index';
import type { AppServerNode } from '../../engine/nodes/AppServerNode';
import { DOCUMENT_RPS, DocumentDbNode } from '../../engine/nodes/NoSqlNodes';
import { documentDb } from '../../levels/catalog/NodeCatalog';
import type { MixEntry } from '../../levels/schema/WaveSpec';
import { app, client, db, flatWave, level, play, wires } from './fixtures';

const FEED = 'GET /feed';
const PAY = 'POST /payments';

/** Two stores behind one server: the routes say which one each endpoint uses. */
const polyglot = (store: Record<string, string>, mix: MixEntry[], rps = 300) =>
  level({
    board: {
      nodes: [client(), app('app', { tier: 'L', routes: [FEED, PAY].map((endpoint) => ({ endpoint, store: store[endpoint] ?? 'db' })) }), db('db', { tier: 'L' }), documentDb('docs', [0, 0])],
      links: [...wires('src>app', 'app>db'), { from: 'app', to: 'docs' }],
    },
    wave: flatWave(rps, mix),
    durationS: 30,
  });

describe('the Document DB (World 3)', () => {
  it('serves 3,000 lookups a second and prices every read and write as one', () => {
    const docs = new DocumentDbNode({ id: 'docs', monthlyCost: 0 }, undefined);
    expect(docs.maxRPS).toBe(DOCUMENT_RPS);
    expect(docs.type).toBe('document-db');
  });

  it('a route names its store, so feeds go to documents and payments stay on SQL', () => {
    const mix: MixEntry[] = [
      { kind: 'read', share: 0.9, endpoint: FEED },
      { kind: 'write', share: 0.1, endpoint: PAY, transactional: true },
    ];
    const sim = createSimulation(polyglot({ [FEED]: 'docs', [PAY]: 'db' }, mix));
    const arrived = { docs: 0, db: 0 };
    while (!sim.done) {
      sim.step();
      for (const { to, response, request } of sim.frame.sent) if (!response && (to === 'docs' || to === 'db')) arrived[to] += request.weight;
    }
    const server = sim.topology.nodes.get('app') as AppServerNode;
    expect(server.stores).toEqual(['db', 'docs']);
    expect(arrived.docs).toBeGreaterThan(7000);
    expect(arrived.db).toBeGreaterThan(700);
    expect(arrived.db).toBeLessThan(1000);
    expect(sim.telemetry.counters.get('doubleCharges') ?? 0).toBe(0);
  });

  it('a transactional write on a store without transactions lands twice when two overlap; plain writes never do', () => {
    const payments: MixEntry[] = [{ kind: 'write', share: 1, endpoint: PAY, transactional: true }];
    const onDocs = createSimulation(polyglot({ [PAY]: 'docs' }, payments, 200));
    play(onDocs);
    expect(onDocs.telemetry.counters.get('doubleCharges')).toBeGreaterThan(20);
    const plain = createSimulation(polyglot({ [PAY]: 'docs' }, [{ kind: 'write', share: 1, endpoint: PAY }], 200));
    play(plain);
    expect(plain.telemetry.counters.get('doubleCharges') ?? 0).toBe(0);
    const onSql = createSimulation(polyglot({ [PAY]: 'db' }, payments, 200));
    play(onSql);
    expect(onSql.telemetry.counters.get('doubleCharges') ?? 0).toBe(0);
  });
});
