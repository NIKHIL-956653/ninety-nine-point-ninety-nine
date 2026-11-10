import { appServer, client, loadBalancer, sqlDb, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import { SURNAMES, countersBoard, countersWave } from './L0_3_MoreCounters';

/**
 * 0.4 The Middleman. Concept: a load balancer distributes requests, checks health, and routes
 * around a dead instance.
 *
 * Broken board: the 0.3 solution, with its budget cut from $620 to $450. The static split can no
 * longer afford its headroom, and when a counter closes, half the alphabet has nowhere to go.
 */

/** Five medium counters behind a round-robin balancer with health checks on: any four can carry the load. */
const balanced: BoardSpec = {
  nodes: [
    client('customers', [1344, 1080], { keys: { weights: SURNAMES } }, 'Customers'),
    loadBalancer('middleman', [1632, 1080], { health: { enabled: true, intervalMs: 5000, timeoutMs: 1000, unhealthyThreshold: 1, healthyThreshold: 1 } }, 'Middleman'),
    ...[1, 2, 3, 4, 5].map((n) => appServer(`counter${n}`, [1920, 648 + n * 144], 'M', {}, `Counter ${n}`)),
    sqlDb('ledger', [2208, 1080], 'XL', { monthlyCost: FREE }, 'Ledger'),
  ],
  links: [wire('customers', 'middleman'), ...[1, 2, 3, 4, 5].flatMap((n) => [wire('middleman', `counter${n}`), wire(`counter${n}`, 'ledger')])],
};

export const theMiddleman: LevelSpec = {
  id: '0.4',
  world: 0,
  title: 'The Middleman',
  brief: ['Same counters, same crowd, a smaller budget.', 'Someone has to send customers to whichever counter is free. And open.'],
  durationS: 180,
  board: countersBoard(10, 'XL'),
  toolbox: { nodes: ['load-balancer', 'app-server'], actions: ['setTier'] },
  wave: countersWave,
  // The second counter goes dark and stops answering. Without health checks, its share of customers waits for nothing.
  chaos: [{ at: 90, type: 'nodeCrash', ofType: 'app-server', nth: 1, silent: true, durationS: 40, label: 'Counter 2 closes', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 400 }, availability: 0.99, budget: 450 },
  brokenFailsOn: ['availability', 'budget'],
  solution: { board: balanced, actions: [] },
};
