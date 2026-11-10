import type { AppTier, Route } from '../../../engine/nodes/AppServerNode';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 1.4 PUT vs PATCH. Concept: PUT replaces the whole resource, so the fields a partial body leaves
 * out become null; PATCH updates only the fields sent.
 *
 * Broken board: the app sends partial profile updates as PUT, and the PUT handler replaces.
 * Every update nulls name and age on the record, and the Corrupt Records counter climbs.
 */

const GET = 'GET /users/{id}';
const PUT = 'PUT /users/{id}';
const PATCH = 'PATCH /users/{id}';

const mix = (updateShare: number): MixEntry[] => [
  { kind: 'read', share: 1 - updateShare, endpoint: GET },
  { kind: 'write', share: updateShare, endpoint: PUT, partial: true },
];

const board = (routes: Route[], patchForPartial: boolean, tier: AppTier): BoardSpec => ({
  nodes: [
    client('app', [1632, 1080], { frontDoor: { patchForPartial } }, 'Mobile app'),
    appServer('api', [1920, 1080], tier, { routes }, 'API'),
    sqlDb('users', [2208, 1080], 'XL', { monthlyCost: FREE }, 'Users DB'),
  ],
  links: [wire('app', 'api'), wire('api', 'users')],
});

export const putVsPatch: LevelSpec = {
  id: '1.4',
  world: 1,
  title: 'PUT vs PATCH',
  brief: ['Every update sends two fields. PUT replaces all five.', 'Watch the record. Then change the verb.'],
  durationS: 180,
  board: board([{ endpoint: GET }, { endpoint: PUT }], false, 'M'),
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'] },
  wave: { keyframes: [{ t: 0, rps: 300 }], mix: mix(0.4) },
  // Bulk profile sync: partial updates x4 for 30 s. 180 reads and 480 updates a second.
  chaos: [{ at: 90, type: 'mixShift', mix: mix(480 / 660), multiplier: 2.2, durationS: 30, label: 'Bulk profile sync', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 250, integrity: { corruptRecords: 0 }, endpoints: [GET, PUT, PATCH] },
  brokenFailsOn: ['integrity'],
  // The app sends PATCH for partial bodies, the API has a PATCH handler (merge by default), and a Large machine takes the sync.
  solution: { board: board([{ endpoint: GET }, { endpoint: PUT }, { endpoint: PATCH }], true, 'L'), actions: [] },
};
