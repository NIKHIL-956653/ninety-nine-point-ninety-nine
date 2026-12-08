import type { SchemaSpec } from '../../../engine/data/Schema';
import type { Route } from '../../../engine/nodes/RouteTable';
import { appServer, client, documentDb, loadBalancer, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec, NodeSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 3.1 The Join Wall. Concept: a relational database at scale hits a ceiling of joins before it
 * hits a ceiling of rows; the document model stores what is read together in one place, so a feed
 * is one lookup instead of seven. ACID where money moves, BASE where it does not.
 *
 * Broken board: every feed read is posts ⋈ contents ⋈ images ⋈ texts ⋈ videos ⋈ comments ⋈ users,
 * all indexed, all hops: seven seeks a read on a Large database that can afford about three
 * hundred of those a second, under six hundred and climbing. The two API servers are fine.
 *
 * Numbers that differ from the blueprint: 600 to 1,600 RPS, not 2,000 to 6,000, so two Extra
 * Large API servers and one Document DB carry it in budget; the second, split SQL node is left out.
 */

const FEED = 'GET /feed';
const POST = 'POST /posts';
const PAY = 'POST /payments';
const SQL = 'ledger';
const DOCS = 'docs';

const schema: SchemaSpec = {
  tables: [
    { name: 'posts', rows: 200_000, columns: [{ name: 'id', pk: true }, { name: 'user_id', ref: 'users', indexed: true }] },
    { name: 'contents', rows: 200_000, columns: [{ name: 'id', pk: true }, { name: 'post_id', ref: 'posts', indexed: true }] },
    { name: 'images', rows: 150_000, columns: [{ name: 'id', pk: true }, { name: 'content_id', ref: 'contents', indexed: true }] },
    { name: 'texts', rows: 200_000, columns: [{ name: 'id', pk: true }, { name: 'content_id', ref: 'contents', indexed: true }] },
    { name: 'videos', rows: 50_000, columns: [{ name: 'id', pk: true }, { name: 'content_id', ref: 'contents', indexed: true }] },
    { name: 'comments', rows: 2_000_000, columns: [{ name: 'id', pk: true }, { name: 'post_id', ref: 'posts', indexed: true }] },
    { name: 'users', rows: 50_000, columns: [{ name: 'id', pk: true }, { name: 'name' }] },
    { name: 'accounts', rows: 50_000, columns: [{ name: 'id', pk: true }, { name: 'balance' }] },
    { name: 'payments', rows: 1_000_000, columns: [{ name: 'id', pk: true }, { name: 'account_id', ref: 'accounts', indexed: true }] },
  ],
};

const routes = (store: Record<string, string>): Route[] => [FEED, POST, PAY].map((endpoint) => ({ endpoint, ...(store[endpoint] && { store: store[endpoint] }) }));

const front = (store: Record<string, string>): NodeSpec[] => [
  client('readers', [1344, 1080], { users: 3000 }, 'Readers'),
  loadBalancer('lb', [1632, 1080], { health: { enabled: true } }, 'Balancer'),
  appServer('api1', [1920, 960], 'XL', { routes: routes(store) }, 'API 1'),
  appServer('api2', [1920, 1200], 'XL', { routes: routes(store) }, 'API 2'),
  sqlDb(SQL, [2208, 1200], 'L', { schema }, 'Ledger SQL'),
];
const frontWires = [wire('readers', 'lb'), wire('lb', 'api1'), wire('lb', 'api2'), wire('api1', SQL), wire('api2', SQL)];

const broken: BoardSpec = { nodes: front({}), links: frontWires };

/** Feeds and posts live as documents; payments stay where the transactions are. */
const polyglot: BoardSpec = {
  nodes: [...front({ [FEED]: DOCS, [POST]: DOCS, [PAY]: SQL }), documentDb(DOCS, [2208, 960], {}, 'Feed Docs')],
  links: [...frontWires, wire('api1', DOCS), wire('api2', DOCS)],
};

/** One feed read, as the relational model has it: seven hops. */
const feedJoin = [
  { table: 'posts', by: 'id' },
  { table: 'contents', by: 'post_id' },
  { table: 'images', by: 'content_id' },
  { table: 'texts', by: 'content_id' },
  { table: 'videos', by: 'content_id' },
  { table: 'comments', by: 'post_id' },
  { table: 'users', by: 'id' },
];

const mix: MixEntry[] = [
  { kind: 'read', share: 0.92, endpoint: FEED, query: feedJoin },
  { kind: 'write', share: 0.05, endpoint: POST, query: [{ table: 'posts', insert: true }, { table: 'contents', insert: true }] },
  // Money: a balance read, a decision, a balance written back. Only a transaction keeps two of these apart.
  { kind: 'write', share: 0.03, endpoint: PAY, transactional: true, query: [{ table: 'accounts', by: 'id', update: true }, { table: 'payments', insert: true }] },
];

export const theJoinWall: LevelSpec = {
  id: '3.1',
  world: 3,
  title: 'The Join Wall',
  brief: ['Seven tables for one feed. The beams fan out and the database drowns.', 'Put the feed where it is read whole. Leave the money where it is safe.'],
  durationS: 180,
  board: broken,
  toolbox: { nodes: ['document-db', 'sql-db'], actions: ['setTier'] },
  wave: {
    keyframes: [
      { t: 0, rps: 600 },
      { t: 120, rps: 1600 },
      { t: 180, rps: 1600 },
    ],
    mix,
  },
  chaos: [{ at: 90, type: 'trafficSpike', multiplier: 1.5, durationS: 40, label: 'Viral day', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 1400, integrity: { doubleCharges: 0 } },
  brokenFailsOn: ['latency', 'availability'],
  // A Document DB wired from both APIs; feed and post routes pointed at it; payments left on the SQL ledger.
  solution: { board: polyglot, actions: [] },
};
