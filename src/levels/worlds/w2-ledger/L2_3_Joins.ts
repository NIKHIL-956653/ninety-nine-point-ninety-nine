import type { SchemaSpec } from '../../../engine/data/Schema';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 2.3 Joins. Concept: a join combines rows across tables through keys; each join is one more
 * seek, an unindexed join is a sweep, and at some rate even indexed joins are too many, which is
 * where a denormalized read model comes in.
 *
 * Broken board: a post page is users ⋈ posts ⋈ comments, and `comments.post_id` has no index:
 * every page view sweeps 200,000 comments. The boss makes it two million.
 *
 * Numbers that differ from the blueprint: 600 RPS, not 700, so the read model fits a Large database.
 */

const PAGE = 'GET /posts/{id}/page';
const POST = 'POST /posts';

const schema = (commentsIndexed: boolean): SchemaSpec => ({
  tables: [
    { name: 'users', rows: 10_000, columns: [{ name: 'id', pk: true }, { name: 'name' }] },
    { name: 'posts', rows: 50_000, columns: [{ name: 'id', pk: true }, { name: 'user_id', ref: 'users', indexed: true }, { name: 'body' }] },
    { name: 'comments', rows: 200_000, columns: [{ name: 'id', pk: true }, { name: 'post_id', ref: 'posts', indexed: commentsIndexed }, { name: 'body' }] },
  ],
  // One row per page, kept up to date by every write: no joins to read, one more row to write.
  fixes: [{ id: 'readModel', label: 'Read model: post_pages', tables: [{ name: 'post_pages', rows: 50_000, columns: [{ name: 'post_id', pk: true }, { name: 'page' }] }] }],
});

const board = (commentsIndexed: boolean): BoardSpec => ({
  nodes: [
    client('readers', [1632, 1080], { users: 1000 }, 'Readers'),
    appServer('api', [1920, 1080], 'L', { routes: [{ endpoint: PAGE }, { endpoint: POST }] }, 'API'),
    sqlDb('db', [2208, 1080], 'L', { schema: schema(commentsIndexed) }, 'Blog DB'),
  ],
  links: [wire('readers', 'api'), wire('api', 'db')],
});

const mix: MixEntry[] = [
  {
    kind: 'read',
    share: 0.9,
    endpoint: PAGE,
    query: [{ table: 'users', by: 'id' }, { table: 'posts', by: 'id' }, { table: 'comments', by: 'post_id' }],
    queryWith: { readModel: [{ table: 'post_pages', by: 'post_id' }] },
  },
  { kind: 'write', share: 0.1, endpoint: POST, query: [{ table: 'posts', insert: true }], queryWith: { readModel: [{ table: 'posts', insert: true }, { table: 'post_pages', insert: true }] } },
];

export const joins: LevelSpec = {
  id: '2.3',
  world: 2,
  title: 'Joins',
  brief: ['One page, three tables. Every orb fans into three beams.', 'Index the join. Then ask whether the joins should exist at all.'],
  durationS: 180,
  board: board(false),
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'], schema: ['keys', 'fixes'] },
  wave: { keyframes: [{ t: 0, rps: 600 }], mix },
  // A viral thread: comments grow tenfold in thirty seconds.
  chaos: [{ at: 90, type: 'tableGrowth', target: 'db', table: 'comments', rows: 1_800_000, durationS: 30, label: 'Viral thread', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 600 },
  brokenFailsOn: ['latency', 'availability'],
  // The index alone leaves three seeks per page at 540 pages a second: more than a Large database has. The read model makes it one.
  solution: { actions: [{ tick: 0, nodeId: 'db', type: 'reconfigure', patch: { fix: 'readModel' } }] },
};
