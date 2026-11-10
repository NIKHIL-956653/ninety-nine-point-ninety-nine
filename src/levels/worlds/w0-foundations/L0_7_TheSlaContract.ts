import { appServer, client, loadBalancer, sqlDb, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 0.7 The SLA Contract. Concept: functional against non-functional requirements; nines as an
 * error budget; percentiles; encryption in transit; fault tolerance; ten times the scale.
 *
 * Broken board: the contract lists ten endpoints and the server routes six, so four answer 404,
 * which counts as failure here. Every wire is plain HTTP. One server, no spare.
 */

const READS = ['GET /products', 'GET /search', 'GET /filter', 'GET /track'];
const WRITES = ['POST /register', 'POST /login', 'POST /cart', 'POST /coupon', 'POST /order', 'POST /payment'];
export const CONTRACT = [...READS, ...WRITES];
/** What the pre-placed server handles. Tracking, coupons, payment and registration were never built. */
const BUILT = CONTRACT.filter((endpoint) => !['GET /track', 'POST /coupon', 'POST /payment', 'POST /register'].includes(endpoint));

// 85% reads, 15% writes, spread evenly within each.
const mix: MixEntry[] = [
  ...READS.map((endpoint): MixEntry => ({ kind: 'read', share: 0.85 / READS.length, endpoint })),
  ...WRITES.map((endpoint): MixEntry => ({ kind: 'write', share: 0.15 / WRITES.length, endpoint })),
];

const routes = (endpoints: string[]): { endpoint: string }[] => endpoints.map((endpoint) => ({ endpoint }));

const broken: BoardSpec = {
  nodes: [
    client('shoppers', [1632, 1080], {}, 'Shoppers'),
    appServer('shop', [1920, 1080], 'M', { routes: routes(BUILT) }, 'Shop'),
    sqlDb('orders', [2208, 1080], 'XL', { monthlyCost: FREE }, 'Orders'),
  ],
  links: [wire('shoppers', 'shop'), wire('shop', 'orders')],
};

const tls = { tls: true };
const fixed: BoardSpec = {
  nodes: [
    client('shoppers', [1344, 1080], {}, 'Shoppers'),
    loadBalancer('balancer', [1632, 1080], { health: { enabled: true, intervalMs: 1000, timeoutMs: 500 } }),
    appServer('shop1', [1920, 960], 'L', { routes: routes(CONTRACT) }, 'Shop 1'),
    appServer('shop2', [1920, 1200], 'L', { routes: routes(CONTRACT) }, 'Shop 2'),
    sqlDb('orders', [2208, 1080], 'XL', { monthlyCost: FREE }, 'Orders'),
  ],
  links: [wire('shoppers', 'balancer', tls), wire('balancer', 'shop1', tls), wire('balancer', 'shop2', tls), wire('shop1', 'orders', tls), wire('shop2', 'orders', tls)],
};

export const theSlaContract: LevelSpec = {
  id: '0.7',
  world: 0,
  title: 'The SLA Contract',
  brief: ['Ten endpoints promised. Three nines promised. Encrypted, promised.', 'Read the contract. Then keep it.'],
  durationS: 180,
  board: broken,
  toolbox: { nodes: ['app-server', 'load-balancer', 'auth-gate'], actions: ['setTier'] },
  wave: { keyframes: [{ t: 0, rps: 150 }], mix },
  // Two beats: an instance refuses connections for 20 s, then ten times the traffic for 15 s.
  chaos: [
    { at: 90, type: 'nodeCrash', ofType: 'app-server', nth: 0, durationS: 20, label: 'Instance crash', boss: true },
    { at: 120, type: 'trafficSpike', multiplier: 10, durationS: 15, label: '10x launch day' },
  ],
  sla: { latency: { percentile: 0.95, maxMs: 200 }, availability: 0.999, budget: 500, endpoints: CONTRACT, integrity: { plaintextWires: 0 } },
  brokenFailsOn: ['availability', 'integrity'],
  solution: { board: fixed, actions: [] },
};
