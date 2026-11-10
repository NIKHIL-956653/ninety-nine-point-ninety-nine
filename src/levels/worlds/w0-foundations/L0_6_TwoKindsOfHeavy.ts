import type { AppTier } from '../../../engine/nodes/AppServerNode';
import { appServer, client, gpuWorker, loadBalancer, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 0.6 Two Kinds of Heavy. Concept: data-intensive and compute-intensive work break in different
 * places, and the bottleneck decides the fix.
 *
 * Broken board: 70% feed reads (200 KB, two database reads each) and 30% photo filters (400 ms of
 * CPU). The filters want 72 workers and the two servers have 16; the feed wants 840 reads a second
 * from a database that does 500. Two different reds.
 */

const feed: MixEntry = { kind: 'read', share: 0.7, endpoint: 'GET /feed', bytes: 200_000, dbReads: 2 };
const filter: MixEntry = { kind: 'write', share: 0.3, endpoint: 'POST /filter', cpuMs: 400, dbReads: 0 };

const board = (tier: AppTier, withGpu: boolean): BoardSpec => ({
  nodes: [
    client('users', [1344, 1080], {}, 'Users'),
    loadBalancer('balancer', [1632, 1080], { health: { enabled: true } }),
    appServer('app1', [1920, 960], tier, {}, 'App 1'),
    appServer('app2', [1920, 1200], tier, {}, 'App 2'),
    sqlDb('feedDb', [2208, 960], 'S', {}, 'Feed DB'),
    ...(withGpu ? [gpuWorker('gpu', [2208, 1200])] : []),
  ],
  links: [
    wire('users', 'balancer'),
    wire('balancer', 'app1'),
    wire('balancer', 'app2'),
    wire('app1', 'feedDb'),
    wire('app2', 'feedDb'),
    ...(withGpu ? [wire('app1', 'gpu'), wire('app2', 'gpu')] : []),
  ],
});

export const twoKindsOfHeavy: LevelSpec = {
  id: '0.6',
  world: 0,
  title: 'Two Kinds of Heavy',
  brief: ['Feeds are heavy to fetch. Filters are heavy to compute.', 'Fix the right one with the right thing.'],
  durationS: 180,
  board: board('M', false),
  toolbox: { nodes: ['app-server', 'gpu-worker', 'sql-db'], actions: ['setTier', 'addIndex'] },
  wave: { keyframes: [{ t: 0, rps: 600 }], mix: [feed, filter] },
  // Filter jobs triple: 420 feeds + 540 filters a second.
  chaos: [
    { at: 90, type: 'mixShift', multiplier: 1.6, mix: [{ ...feed, share: 0.4375 }, { ...filter, share: 0.5625 }], durationS: 30, label: 'Viral filter', boss: true },
  ],
  sla: { latency: { percentile: 0.99, maxMs: 600 }, availability: 0.995, budget: 1100 },
  brokenFailsOn: ['latency', 'availability'],
  // A GPU Worker for the filters, an index for the feed, and servers big enough to carry the viral burst through.
  solution: { board: board('L', true), actions: [{ tick: 0, type: 'addIndex', nodeId: 'feedDb' }] },
};
