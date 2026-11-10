import { appServer, authoritative, client, dnsServer, resolver, sqlDb, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';

/**
 * 1.1 Phonebook. Concept: the DNS resolution chain (Resolver → Root → TLD → Authoritative → IP),
 * caching at the browser, OS and resolver, and the record TTL.
 *
 * Broken board: nothing caches, so every request walks the whole chain (230 ms) before it may
 * touch a healthy server: p99 sits near 260 ms against a 120 ms target.
 *
 * Numbers that differ from the blueprint: the migration keeps the old address alive for 20 s
 * (the boss's durationS), as a planned cutover does. Without that grace, every cached record is
 * wrong for the rest of its TTL and no TTL on the slider (1–300 s) passes 99.5% at 300 RPS.
 */

export const HOST = 'alienbank.com';

/** The DNS set on the top row; the server and its ledger below. */
export const phonebookBoard = (cache: boolean, ttlS: number, frontDoor: { browserCache?: boolean; osCache?: boolean } = {}): BoardSpec => ({
  nodes: [
    client('customers', [1344, 1080], { users: 2000, frontDoor }, 'Customers'),
    resolver('resolver', [1632, 792], { cache }),
    dnsServer('root', [1920, 648], 'dns-root'),
    dnsServer('tld', [1920, 792], 'dns-tld'),
    authoritative('zone', [1920, 936], { [HOST]: 'app' }, ttlS),
    appServer('app', [1920, 1200], 'M', {}, 'App Server'),
    sqlDb('ledger', [2208, 1200], 'XL', { monthlyCost: FREE }, 'Ledger'),
  ],
  links: [
    wire('customers', 'resolver', { latencyMs: 10 }),
    wire('resolver', 'root', { latencyMs: 40 }),
    wire('resolver', 'tld', { latencyMs: 30 }),
    wire('resolver', 'zone', { latencyMs: 30 }),
    wire('customers', 'app'),
    wire('app', 'ledger'),
  ],
});

export const phonebook: LevelSpec = {
  id: '1.1',
  world: 1,
  title: 'Phonebook',
  brief: ['Every request looks the number up before it dials.', 'Remember it. Then decide for how long.'],
  durationS: 180,
  board: phonebookBoard(false, 300),
  toolbox: { nodes: [], actions: ['reconfigure'] },
  wave: { keyframes: [{ t: 0, rps: 300 }], mix: [{ kind: 'read', share: 1, host: HOST }] },
  // The server moves. The old address answers for 20 more seconds; a record cached for longer than that points at nothing.
  chaos: [{ at: 90, type: 'dnsIpChange', target: 'app', durationS: 20, label: 'Server migration', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 120 }, availability: 0.995, budget: 300 },
  brokenFailsOn: ['latency'],
  // Cache in the browser and at the resolver, and keep records for 10 s: well inside the grace period, and the chain is walked every ten seconds, not every request.
  solution: { board: phonebookBoard(true, 10, { browserCache: true }), actions: [] },
};
