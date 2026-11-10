import type { AppTier } from '../../../engine/nodes/AppServerNode';
import { appServer, client, sqlDb, staticRouter, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { WaveSpec } from '../../schema/WaveSpec';

/**
 * 0.3 More Counters. Concept: horizontal scaling, and why a static split leaves one counter idle
 * while the other burns. It foreshadows range-partition hotspots.
 *
 * Broken board: a sign on the wall sends surnames A-M to Counter 1 and N-Z to Counter 2. 65% of
 * customers are A-M, so at 1,200 RPS Counter 1 runs at 98% and Counter 2 at 53%.
 */

/** Surnames as keys 1..26. A-M are 5% each (65% in all); N-Z share the other 35%. */
export const SURNAMES = Array.from({ length: 26 }, (_, letter) => (letter < 13 ? 5 : 35 / 13));

/** The wave 0.3 and 0.4 share: 1,000 to 1,400 RPS over 1:30, then hold. 80% reads. */
export const countersWave: WaveSpec = {
  keyframes: [
    { t: 0, rps: 1000 },
    { t: 90, rps: 1400 },
    { t: 180, rps: 1400 },
  ],
  mix: [
    { kind: 'read', share: 0.8 },
    { kind: 'write', share: 0.2 },
  ],
};

/** Customers, a Static Router split after letter `split`, two counters, one shared ledger. */
export const countersBoard = (split: number, second: AppTier): BoardSpec => ({
  nodes: [
    client('customers', [1344, 1080], { keys: { weights: SURNAMES } }, 'Customers'),
    staticRouter('sign', [1632, 1080], [{ upTo: split, to: 'counter1' }, { upTo: 26, to: 'counter2' }]),
    appServer('counter1', [1920, 960], 'L', {}, 'Counter 1'),
    appServer('counter2', [1920, 1200], second, {}, 'Counter 2'),
    sqlDb('ledger', [2208, 1080], 'XL', { monthlyCost: FREE }, 'Ledger'),
  ],
  links: [wire('customers', 'sign'), wire('sign', 'counter1'), wire('sign', 'counter2'), wire('counter1', 'ledger'), wire('counter2', 'ledger')],
});

export const moreCounters: LevelSpec = {
  id: '0.3',
  world: 0,
  title: 'More Counters',
  brief: ['Two counters, one sign: A to M left, N to Z right.', 'One is drowning. The other is half asleep.'],
  durationS: 180,
  board: countersBoard(13, 'L'),
  toolbox: { nodes: ['app-server'], actions: ['setTier'] },
  wave: countersWave,
  // N-Z customers arrive 1.8x as often: whatever ranges the player tuned are now wrong.
  chaos: [{ at: 90, type: 'keySurge', firstKey: 14, lastKey: 26, multiplier: 1.8, durationS: 30, label: 'Festival weekend', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 400 }, availability: 0.99, budget: 620 },
  brokenFailsOn: ['latency', 'availability'],
  // Move the split to J so each side takes half, and give the N-Z side the headroom the festival needs. It works, and it costs.
  solution: { board: countersBoard(10, 'XL'), actions: [] },
};
