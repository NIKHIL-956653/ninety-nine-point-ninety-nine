import type { SchemaSpec } from '../../../engine/data/Schema';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 2.1 Rows and Keys. Concept: tables, rows, columns; a primary key identifies a row and gives a
 * fast lookup, because it is an index.
 *
 * Broken board: `users` has no primary key. GET /users/{id} sweeps every row, and the table grows
 * all level long because a fifth of the traffic is signups: service time climbs while the request
 * rate stays flat. The boss doubles the table.
 *
 * Numbers that differ from the blueprint: 300 RPS, not 400, so a Medium database fits the budget.
 */

const GET_USER = 'GET /users/{id}';
const SIGNUP = 'POST /users';

const schema = (pk: boolean): SchemaSpec => ({
  tables: [{ name: 'users', rows: 500, columns: [{ name: 'id', pk }, { name: 'email' }, { name: 'name' }, { name: 'created_at' }] }],
});

const board = (pk: boolean): BoardSpec => ({
  nodes: [
    client('visitors', [1632, 1080], { users: 500 }, 'Visitors'),
    appServer('api', [1920, 1080], 'M', { routes: [{ endpoint: GET_USER }, { endpoint: SIGNUP }] }, 'API'),
    sqlDb('users', [2208, 1080], 'M', { schema: schema(pk) }, 'Users DB'),
  ],
  links: [wire('visitors', 'api'), wire('api', 'users')],
});

const mix: MixEntry[] = [
  { kind: 'read', share: 0.8, endpoint: GET_USER, query: [{ table: 'users', by: 'id' }] },
  { kind: 'write', share: 0.2, endpoint: SIGNUP, query: [{ table: 'users', insert: true }] },
];

export const rowsAndKeys: LevelSpec = {
  id: '2.1',
  world: 2,
  title: 'Rows and Keys',
  brief: ['Same traffic all level. Latency climbs anyway.', 'Open the database. Watch the beam sweep. Give the rows a key.'],
  durationS: 180,
  board: board(false),
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'], schema: ['keys'] },
  wave: { keyframes: [{ t: 0, rps: 300 }], mix },
  // A signup campaign: the table doubles in thirty seconds, and so does every sweep.
  chaos: [{ at: 90, type: 'tableGrowth', target: 'users', table: 'users', rows: 6500, durationS: 30, label: 'Signup campaign', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 120 }, availability: 0.999, budget: 350 },
  brokenFailsOn: ['latency', 'availability'],
  // PRIMARY KEY on users.id: the sweep becomes a hop of log2 N steps, and the table can grow all it likes.
  solution: { actions: [{ tick: 0, nodeId: 'users', type: 'reconfigure', patch: { column: { table: 'users', name: 'id', set: { pk: true } } } }] },
};
