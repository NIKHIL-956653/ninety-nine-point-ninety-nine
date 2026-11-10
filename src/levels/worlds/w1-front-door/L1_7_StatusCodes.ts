import type { AppTier } from '../../../engine/nodes/AppServerNode';
import { appServer, attacker, authGate, client, sink, sqlDb, tap, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec, NodeSpec } from '../../schema/LevelSpec';

/**
 * 1.7 Status Codes. Concept: 2xx/3xx/4xx/5xx; 301 against 302; 401 against 403; never naming
 * internals in an error body; logging the details instead.
 *
 * Broken board: traffic hits the old domain, whose legacy Small server answers 302 to the new
 * one. Every request bounces twice and the legacy server melts under the full load. Admin
 * endpoints have no permission check, and 500 bodies name the database host.
 *
 * Numbers that differ from the blueprint: the bad deploy fails 2% of requests for 30 s, not 20%
 * for 40 s. At 20% the deploy alone spends nine times the 99.5% error budget, so no board passes.
 */

const PRODUCTS = 'GET /products';
const ORDER = 'POST /order';
const ADMIN = 'GET /admin';

const shop = (tier: AppTier, errorBody: 'detailed' | 'generic'): NodeSpec =>
  appServer('shop', [2208, 1080], tier, { routes: [{ endpoint: PRODUCTS }, { endpoint: ORDER, requires: 'user' }, { endpoint: ADMIN, requires: 'admin' }], errorBody }, 'Shop');

/** The old domain's machine: two workers that do nothing but answer "go there". 400 bounces a second. */
const legacy = (to: string, permanent: boolean): NodeSpec => appServer('legacy', [1632, 936], 'S', { workerThreads: 2, baseLatencyMs: 5, redirect: { to, permanent } }, 'old-shop.com');

const common: NodeSpec[] = [
  client('shoppers', [1344, 1080], { users: 500 }, 'Shoppers'),
  attacker('scannerBot', [1920, 1440], { counter: 'dbBotHits', rps: 100, mix: { kind: 'bot', share: 1, endpoint: 'SELECT *' } }, 'Scanner bot'),
  sqlDb('db', [2496, 1080], 'XL', { monthlyCost: FREE }, 'db-server-01'),
  sink('scanner', [1920, 1296], 'scanner', { feeds: 'scannerBot' }, 'Scanner'),
  sink('logs', [2496, 816], 'logging', {}, 'Logging'),
];
const commonWires = [wire('shop', 'db'), wire('scannerBot', 'db'), tap('shop', 'scanner'), tap('shop', 'logs')];

const broken: BoardSpec = {
  nodes: [...common, legacy('shop', false), shop('M', 'detailed')],
  links: [wire('shoppers', 'legacy'), wire('shoppers', 'shop'), ...commonWires],
};

const fixed: BoardSpec = {
  nodes: [
    ...common,
    legacy('gate', true),
    authGate('gate', [1920, 1080], { protect: [ORDER, ADMIN], adminOnly: [ADMIN] }, 'Auth Gate'),
    shop('L', 'generic'),
  ],
  links: [wire('shoppers', 'legacy'), wire('shoppers', 'gate'), wire('gate', 'shop'), ...commonWires],
};

export const statusCodes: LevelSpec = {
  id: '1.7',
  world: 1,
  title: 'Status Codes',
  brief: ['Every request bounces off the old address. Anyone can open /admin.', 'Say it once. Check at the door. Name nothing.'],
  durationS: 180,
  board: broken,
  toolbox: { nodes: ['auth-gate', 'app-server'], actions: ['reconfigure', 'setTier'] },
  wave: {
    keyframes: [{ t: 0, rps: 500 }],
    mix: [
      { kind: 'read', share: 0.55, endpoint: PRODUCTS },
      { kind: 'write', share: 0.15, endpoint: ORDER },
      { kind: 'write', share: 0.1, endpoint: ORDER, auth: 'none' },
      { kind: 'read', share: 0.1, endpoint: ADMIN, auth: 'admin' },
      { kind: 'read', share: 0.1, endpoint: ADMIN, auth: 'user' },
    ],
  },
  // Bad deploy: one request in fifty fails for 30 s. A detailed error body names db-server-01, and the scanner reads it.
  chaos: [{ at: 90, type: 'errorInject', target: 'shop', errorRate: 0.02, durationS: 30, label: 'Bad deploy', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 200 }, availability: 0.995, budget: 350, integrity: { unauthorizedAccess: 0, dbBotHits: 0 } },
  brokenFailsOn: ['availability', 'integrity'],
  // 301 so each client bounces once; a gate that answers 401 and 403; generic error bodies with the details in the log.
  solution: { board: fixed, actions: [] },
};
