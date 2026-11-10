import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';

/**
 * 0.2 Bigger Machine. Concept: vertical scaling (more CPU and RAM on one server), and its ceiling.
 *
 * Broken board: one App Server S (200 RPS) behind traffic that ramps from 150 to 2,500 RPS.
 * It saturates in the first seconds, glows red, shakes and drops.
 *
 * Numbers that differ from the blueprint: the ramp ends at 1:30, not 2:00, so that the boss
 * (x1.3 at 1:30) really is 3,250 RPS against the 2XL's 3,200, as the level's Aha says.
 */
const board = (tier: 'S' | '2XL'): BoardSpec => ({
  nodes: [
    client('customers', [1632, 1080], {}, 'Customers'),
    appServer('server', [1920, 1080], tier, {}, 'Server'),
    sqlDb('ledger', [2208, 1080], 'XL', { monthlyCost: FREE }, 'Ledger'),
  ],
  links: [wire('customers', 'server'), wire('server', 'ledger')],
});

export const biggerMachine: LevelSpec = {
  id: '0.2',
  world: 0,
  title: 'Bigger Machine',
  brief: ['One server. Twelve times the traffic by the end.', 'Buy a bigger one. Then find out how big they come.'],
  durationS: 180,
  board: board('S'),
  toolbox: { nodes: [], actions: ['setTier'] },
  wave: {
    keyframes: [
      { t: 0, rps: 150 },
      { t: 90, rps: 2500 },
      { t: 180, rps: 2500 },
    ],
    mix: [{ kind: 'read', share: 1 }],
  },
  // 3,250 RPS: 1.6% over the biggest machine there is. The queue creeps up for twenty seconds.
  chaos: [{ at: 90, type: 'trafficSpike', multiplier: 1.3, durationS: 20, label: 'Payday', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 500 }, availability: 0.995, budget: 700 },
  brokenFailsOn: ['latency', 'availability'],
  // Set in the build phase, so there is no restart to pay for.
  solution: { board: board('2XL'), actions: [] },
};
