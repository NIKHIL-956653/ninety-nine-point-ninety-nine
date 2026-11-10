import type { Route } from '../../../engine/nodes/AppServerNode';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 1.5 Nested, Filtered, Paginated. Concept: nested routes (/blogs/{id}/comments) against query
 * filters, pagination with page and size, and why a response's size is a cost.
 *
 * Broken board: GET /users returns the whole table, 50,000 rows and 5 MB. Each response is a
 * melon that takes 40 ms of wire and a full scan of the database; the wire backs up, latency
 * climbs past the timeout, and the database spends ten reads on every one of them.
 */

const USERS = 'GET /users';
const POST_COMMENTS = 'GET /blogs/{id}/comments';
const ALL_COMMENTS = 'GET /comments';

const routes = (pageSize: number | undefined): Route[] => [
  { endpoint: USERS, rows: 50_000, ...(pageSize !== undefined && { pageSize }) },
  { endpoint: POST_COMMENTS, rows: 40 },
  { endpoint: ALL_COMMENTS, rows: 400_000, ...(pageSize !== undefined && { pageSize }) },
];

const board = (pageSize: number | undefined): BoardSpec => ({
  nodes: [
    client('readers', [1632, 1080], {}, 'Readers'),
    appServer('api', [1920, 1080], 'M', { routes: routes(pageSize) }, 'API'),
    sqlDb('db', [2208, 1080], 'XL', { monthlyCost: FREE }, 'Blog DB'),
  ],
  links: [wire('readers', 'api'), wire('api', 'db')],
});

const normal: MixEntry[] = [
  { kind: 'read', share: 0.4, endpoint: USERS },
  { kind: 'read', share: 0.6, endpoint: POST_COMMENTS },
];
/** A partner's export job: every comment, over and over. */
const exporting: MixEntry[] = [
  { kind: 'read', share: 0.36, endpoint: USERS },
  { kind: 'read', share: 0.54, endpoint: POST_COMMENTS },
  { kind: 'read', share: 0.1, endpoint: ALL_COMMENTS },
];

export const paginated: LevelSpec = {
  id: '1.5',
  world: 1,
  title: 'Nested, Filtered, Paginated',
  brief: ['The wire is a snake swallowing melons.', 'Size equals payload. Hand out pages.'],
  durationS: 180,
  board: board(undefined),
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'] },
  wave: { keyframes: [{ t: 0, rps: 250 }], mix: normal },
  chaos: [{ at: 90, type: 'mixShift', mix: exporting, multiplier: 1.1, durationS: 60, label: 'Export job', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 200 }, availability: 0.995, budget: 300, integrity: { peakWireUtilization: 80 } },
  brokenFailsOn: ['latency', 'availability', 'integrity'],
  // Fifty rows a page: the melons become peas, and the scans become lookups.
  solution: { board: board(50), actions: [] },
};
