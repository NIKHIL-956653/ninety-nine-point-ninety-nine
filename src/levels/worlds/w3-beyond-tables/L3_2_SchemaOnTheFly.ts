import type { SchemaSpec } from '../../../engine/data/Schema';
import type { Route } from '../../../engine/nodes/RouteTable';
import { appServer, client, documentDb, loadBalancer, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec, NodeSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 3.2 Schema on the Fly. Concept: a relational table has one fixed shape, and changing it on a
 * live table is an ALTER TABLE that locks everything for as long as it runs; an online migration
 * copies into a shadow table instead (writes cost three times as much while it runs, nothing
 * locks); a document store takes a document of any shape from the first one.
 *
 * Broken board: the product team ships video posts. At the launch the ALTER TABLE fires on the
 * posts table and the whole database padlocks for twenty seconds; after that, posts with the new
 * field are stored. Online Migration alone avoids the padlock but rejects every video post until
 * the copy cuts over. A Document DB for posts takes them at once.
 */

const GET_POST = 'GET /posts/{id}';
const GET_USER = 'GET /users/{id}';
const POST = 'POST /posts';
const SQL = 'db';
const DOCS = 'docs';
const REJECTED = 'rejectedWrites';

const schema: SchemaSpec = {
  tables: [
    { name: 'posts', rows: 500_000, columns: [{ name: 'id', pk: true }, { name: 'user_id', ref: 'users', indexed: true }, { name: 'body' }] },
    { name: 'users', rows: 50_000, columns: [{ name: 'id', pk: true }, { name: 'name' }] },
  ],
};

const routes = (store: Record<string, string>): Route[] => [GET_POST, GET_USER, POST].map((endpoint) => ({ endpoint, ...(store[endpoint] && { store: store[endpoint] }) }));

const front = (store: Record<string, string>, online: boolean): NodeSpec[] => [
  client('members', [1344, 1080], { users: 2000 }, 'Members'),
  loadBalancer('lb', [1632, 1080], { health: { enabled: true } }, 'Balancer'),
  appServer('api1', [1920, 960], 'L', { routes: routes(store) }, 'API 1'),
  appServer('api2', [1920, 1200], 'L', { routes: routes(store) }, 'API 2'),
  sqlDb(SQL, [2208, 1200], 'L', { schema, onlineMigration: online }, 'Members SQL'),
];
const frontWires = [wire('members', 'lb'), wire('lb', 'api1'), wire('lb', 'api2'), wire('api1', SQL), wire('api2', SQL)];

const broken: BoardSpec = { nodes: front({}, false), links: frontWires };

/** Posts live as documents, any shape; the users table stays on SQL, which migrates online. */
const solved: BoardSpec = {
  nodes: [...front({ [GET_POST]: DOCS, [POST]: DOCS, [GET_USER]: SQL }, true), documentDb(DOCS, [2208, 960], {}, 'Post Docs')],
  links: [...frontWires, wire('api1', DOCS), wire('api2', DOCS)],
};

const mix = (videoShare: number): MixEntry[] => [
  { kind: 'read', share: 0.6, endpoint: GET_POST, query: [{ table: 'posts', by: 'id' }] },
  { kind: 'read', share: 0.2, endpoint: GET_USER, query: [{ table: 'users', by: 'id' }] },
  { kind: 'write', share: 0.2 - videoShare, endpoint: POST, query: [{ table: 'posts', insert: true }] },
  // The new feature: a post with a video field. A table without the column cannot store it.
  ...(videoShare > 0 ? [{ kind: 'write' as const, share: videoShare, endpoint: POST, fields: ['video'], query: [{ table: 'posts', insert: true }] }] : []),
];

export const schemaOnTheFly: LevelSpec = {
  id: '3.2',
  world: 3,
  title: 'Schema on the Fly',
  brief: ['Video posts ship at 1:30. The table needs a column it does not have.', 'ALTER TABLE locks everything. Find the shape that does not care.'],
  durationS: 180,
  board: broken,
  toolbox: { nodes: ['document-db'], actions: ['setTier'], schema: ['migration'] },
  wave: { keyframes: [{ t: 0, rps: 600 }], mix: mix(0) },
  // Feature launch: the ALTER TABLE fires (a 20 s lock, or a 30 s copy online), and from then on 30% of posts carry the video field.
  chaos: [
    { at: 90, type: 'schemaChange', target: SQL, table: 'posts', column: 'video', durationS: 30, label: 'Feature launch', boss: true },
    { at: 90, type: 'mixShift', mix: mix(0.06), multiplier: 1, durationS: 90, label: 'Video posts' },
  ],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 900, integrity: { [REJECTED]: 0 } },
  brokenFailsOn: ['availability'],
  // Online Migration on the SQL node (no padlock for the users table), posts routed to a Document DB (video field stored from the first one).
  solution: { board: solved, actions: [] },
};
