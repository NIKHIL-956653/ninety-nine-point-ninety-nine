import type { DeleteRule, SchemaSpec } from '../../../engine/data/Schema';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { Action, BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 2.5 ON DELETE. Concept: what a foreign key does when the row it points at is deleted: NO ACTION
 * and RESTRICT refuse, CASCADE follows the chain down, SET NULL keeps the row and drops the link.
 * A large synchronous cascade holds the table lock for as long as it runs.
 *
 * Broken board: a wave of delete-my-account requests. Every foreign key is NO ACTION, so each
 * delete of a user with posts is refused with 409 and the Compliance Violations counter climbs.
 * The brief: remove the user and their posts; keep other people's comments, with no comment left
 * pointing at a post that is gone.
 *
 * Numbers that differ from the blueprint: 180 RPS, not 300, so a Medium database fits the budget.
 */

const GET_POST = 'GET /posts/{id}';
const COMMENT = 'POST /comments';
const DELETE_ME = 'DELETE /users/{id}';
const ORPHANS = 'orphanedComments';

const schema = (): SchemaSpec => ({
  tables: [
    { name: 'users', rows: 10_000, columns: [{ name: 'id', pk: true }, { name: 'name' }] },
    { name: 'posts', rows: 100_000, columns: [{ name: 'id', pk: true }, { name: 'user_id', ref: 'users', fk: true }, { name: 'body' }] },
    {
      name: 'comments',
      rows: 600_000,
      columns: [{ name: 'id', pk: true }, { name: 'post_id', ref: 'posts', fk: true, indexed: true, nullCounter: ORPHANS }, { name: 'user_id', ref: 'users', fk: true }, { name: 'body' }],
    },
  ],
});

const board: BoardSpec = {
  nodes: [
    client('members', [1632, 1080], { users: 800 }, 'Members'),
    appServer('api', [1920, 1080], 'M', { routes: [{ endpoint: GET_POST }, { endpoint: COMMENT }, { endpoint: DELETE_ME }] }, 'API'),
    sqlDb('db', [2208, 1080], 'M', { schema: schema() }, 'Forum DB'),
  ],
  links: [wire('members', 'api'), wire('api', 'db')],
};

const mix: MixEntry[] = [
  { kind: 'read', share: 0.75, endpoint: GET_POST, query: [{ table: 'posts', by: 'id' }, { table: 'users', by: 'id' }, { table: 'comments', by: 'post_id' }] },
  { kind: 'write', share: 0.2, endpoint: COMMENT, query: [{ table: 'comments', insert: true }] },
  { kind: 'write', share: 0.05, endpoint: DELETE_ME, query: [{ table: 'users', by: 'id', delete: true }] },
];

const rule = (table: string, name: string, onDelete: DeleteRule): Action => ({ tick: 0, nodeId: 'db', type: 'reconfigure', patch: { column: { table, name, set: { onDelete } } } });

export const onDelete: LevelSpec = {
  id: '2.5',
  world: 2,
  title: 'ON DELETE',
  brief: ['Delete the user. Delete their posts. Keep what others wrote.', 'Every key refuses. Then one user has 450,000 rows under them.'],
  durationS: 180,
  board,
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'], schema: ['onDelete', 'asyncDelete'] },
  wave: { keyframes: [{ t: 0, rps: 180 }], mix },
  // The celebrity: 50,000 posts and 400,000 comments. A synchronous CASCADE holds the lock for 25 seconds.
  chaos: [{ at: 90, type: 'bigDelete', target: 'db', table: 'users', children: { posts: 50_000, comments: 400_000 }, durationS: 0, label: 'Delete the celebrity', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 200 }, availability: 0.995, budget: 400, integrity: { complianceViolations: 0, [ORPHANS]: 0 } },
  brokenFailsOn: ['integrity'],
  // posts.user_id CASCADE, comments.post_id CASCADE (no comment outlives its post), comments.user_id SET NULL (other people's threads keep the words), and Async Delete so the celebrity is a slow fuse, not a padlock.
  solution: {
    actions: [rule('posts', 'user_id', 'cascade'), rule('comments', 'post_id', 'cascade'), rule('comments', 'user_id', 'set-null'), { tick: 0, nodeId: 'db', type: 'reconfigure', patch: { asyncDelete: true } }],
  },
};
