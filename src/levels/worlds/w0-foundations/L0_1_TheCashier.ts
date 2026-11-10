import type { LevelSpec } from '../../schema/LevelSpec';

/**
 * 0.1 The Cashier. Concept: a system is components with a common goal (client, backend, database);
 * a queue obeys Little's Law; slow processing is fixed by better code.
 *
 * Broken board: 3 RPS into a counter that serves 2. The queue grows by one request a second,
 * latency climbs in a straight line, and at 0:50 the 50-slot queue is full and 503s start.
 */
export const theCashier: LevelSpec = {
  id: '0.1',
  world: 0,
  title: 'The Cashier',
  brief: ['One counter. A line that keeps growing.', 'Serve everyone in under 1.5 seconds without buying anything.'],
  durationS: 180,

  board: {
    nodes: [
      {
        id: 'customers',
        type: 'client',
        x: 1632,
        y: 1080,
        label: 'Customers',
        // Long enough that a full queue (50 / 2 RPS = 25 s) answers late instead of timing out: the lesson here is the 503.
        config: { timeoutMs: 30_000 },
      },
      {
        id: 'counter',
        type: 'app-server',
        x: 1920,
        y: 1080,
        label: 'Legacy Counter',
        config: {
          workerThreads: 1,
          baseLatencyMs: 500, // 2 RPS
          maxQueueSize: 50,
          monthlyCost: 30,
          // An introductory node: it keeps its nominal rate under overload, so the queue grows at exactly lambda - C.
          degradationCurve: { knee: 0.8, kappa: 0 },
        },
      },
      { id: 'ledger', type: 'sql-db', x: 2208, y: 1080, label: 'Ledger', config: { tier: 'S', monthlyCost: 0 } },
    ],
    links: [
      { from: 'customers', to: 'counter' },
      { from: 'counter', to: 'ledger' },
    ],
  },

  // No new nodes. Each use: -30% service time. 500 -> 350 -> 245 -> 172 ms = 5.8 RPS.
  toolbox: { nodes: [], actions: ['optimizeCode'] },

  wave: {
    keyframes: [
      { t: 0, rps: 3 },
      { t: 60, rps: 3 },
      { t: 120, rps: 5 },
      { t: 180, rps: 5 },
    ],
    mix: [{ kind: 'read', share: 1 }],
  },

  // A small burst the optimized counter absorbs through its queue.
  chaos: [{ at: 90, type: 'trafficSpike', multiplier: 1.5, durationS: 10, label: 'Lunch rush', boss: true }],

  sla: { latency: { percentile: 0.99, maxMs: 1500 }, availability: 0.99, budget: 40 },
  brokenFailsOn: ['latency', 'availability'],

  solution: {
    actions: [
      { tick: 0, type: 'optimizeCode', nodeId: 'counter' },
      { tick: 0, type: 'optimizeCode', nodeId: 'counter' },
      { tick: 0, type: 'optimizeCode', nodeId: 'counter' },
    ],
  },
};
