import { appServer, client, loadBalancer, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec, NodeSpec } from '../../schema/LevelSpec';

/**
 * 0.5 One Ledger. Concept: separate records drift apart; a centralized database is the single
 * source of truth, and becomes the bottleneck.
 *
 * Broken board: two counters, each with its own ledger. Withdrawals from the same account land
 * on different counters, the balances diverge, and the integrity counters climb.
 *
 * Numbers that differ from the blueprint: 500 RPS, not 600. At 600 the payday burst (writes x3)
 * overloads even the Large database the budget allows, so no board could pass.
 */

const front: NodeSpec[] = [
  client('customers', [1344, 1080], { keys: { count: 2000, s: 0.6 } }, 'Customers'),
  loadBalancer('middleman', [1632, 1080], { health: { enabled: true } }, 'Middleman'),
  appServer('counter1', [1920, 960], 'M', {}, 'Counter 1'),
  appServer('counter2', [1920, 1200], 'M', {}, 'Counter 2'),
];
const frontWires = [wire('customers', 'middleman'), wire('middleman', 'counter1'), wire('middleman', 'counter2')];

const twoLedgers: BoardSpec = {
  nodes: [...front, sqlDb('ledger1', [2208, 960], 'M', { dataset: 'ledger' }, 'Ledger 1'), sqlDb('ledger2', [2208, 1200], 'M', { dataset: 'ledger' }, 'Ledger 2')],
  links: [...frontWires, wire('counter1', 'ledger1'), wire('counter2', 'ledger2')],
};

const oneLedger: BoardSpec = {
  nodes: [...front, sqlDb('ledger', [2208, 1080], 'L', { dataset: 'ledger' }, 'Ledger')],
  links: [...frontWires, wire('counter1', 'ledger'), wire('counter2', 'ledger')],
};

export const oneLedgerLevel: LevelSpec = {
  id: '0.5',
  world: 0,
  title: 'One Ledger',
  brief: ['Two counters, two ledgers, one account.', 'Make every counter read the same balance.'],
  durationS: 180,
  board: twoLedgers,
  toolbox: { nodes: ['sql-db'], actions: ['setTier'] },
  wave: {
    keyframes: [{ t: 0, rps: 500 }],
    mix: [
      { kind: 'read', share: 0.7 },
      { kind: 'write', share: 0.3 },
    ],
  },
  // Writes triple: 350 reads + 450 writes a second. The one ledger everything now depends on is the only red ring on the board.
  chaos: [
    {
      at: 90,
      type: 'mixShift',
      multiplier: 1.6,
      mix: [
        { kind: 'read', share: 0.4375 },
        { kind: 'write', share: 0.5625 },
      ],
      durationS: 30,
      label: 'Payday',
      boss: true,
    },
  ],
  sla: { latency: { percentile: 0.99, maxMs: 400 }, availability: 0.995, budget: 700, integrity: { inconsistentReads: 0, doubleSpends: 0 } },
  brokenFailsOn: ['integrity'],
  solution: { board: oneLedger, actions: [] },
};
