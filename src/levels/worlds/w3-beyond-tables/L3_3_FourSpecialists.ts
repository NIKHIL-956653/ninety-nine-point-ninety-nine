import type { SchemaSpec } from '../../../engine/data/Schema';
import type { Route } from '../../../engine/nodes/RouteTable';
import { appServer, client, columnar, documentDb, graphDb, keyValue, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec, NodeSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 3.3 Four Specialists. Concept: key-value, columnar, graph and document stores are each fast for
 * one access pattern and burn under another; polyglot persistence routes each workload to its
 * specialist.
 *
 * Broken board: one Large SQL serves sessions by id, a dashboard's AVG(marks) over ten million
 * rows, friends-of-friends-of-friends recommendations, and profiles of varying shape. The
 * sessions alone fill it; the averages sweep ten million rows; the third level of friends is a
 * self-join with no index. It catches fire on three of the four.
 *
 * Numbers that differ from the blueprint: one tenth of the request rates (1,000 session reads a
 * second, not 10,000) so one Extra Large API carries the front; one p99 for everything at 150 ms,
 * analytics being too rare to reach it; a traversal fans out five ways per level.
 */

const SESSION = 'GET /sessions/{id}';
const AVERAGE = 'GET /dashboard/averages';
const MARK = 'POST /marks';
const RECOMMEND = 'GET /users/{id}/recommendations';
const PROFILE = 'GET /profiles/{id}';
const EDIT_PROFILE = 'PATCH /profiles/{id}';
const SQL = 'sql';

const schema: SchemaSpec = {
  tables: [
    { name: 'sessions', rows: 1_000_000, columns: [{ name: 'id', pk: true }, { name: 'user_id' }] },
    { name: 'marks', rows: 10_000_000, columns: [{ name: 'id', pk: true }, { name: 'student_id' }, { name: 'mark' }] },
    { name: 'friends', rows: 2_000_000, columns: [{ name: 'user_id', indexed: true }, { name: 'friend_id' }] },
    { name: 'profiles', rows: 100_000, columns: [{ name: 'id', pk: true }, { name: 'fields' }] },
  ],
};

const ENDPOINTS = [SESSION, AVERAGE, MARK, RECOMMEND, PROFILE, EDIT_PROFILE];
const routes = (store: Record<string, string>): Route[] => ENDPOINTS.map((endpoint) => ({ endpoint, ...(store[endpoint] && { store: store[endpoint] }) }));

const front = (store: Record<string, string>): NodeSpec[] => [client('campus', [1344, 1080], { users: 3000 }, 'Campus'), appServer('api', [1632, 1080], 'XL', { routes: routes(store) }, 'API')];

const broken: BoardSpec = { nodes: [...front({}), sqlDb(SQL, [1920, 1080], 'L', { schema }, 'The One SQL')], links: [wire('campus', 'api'), wire('api', SQL)] };

/** Each workload on the store built for it; the generalist is gone, and so is its bill. */
const specialists: BoardSpec = {
  nodes: [
    ...front({ [SESSION]: 'kv', [AVERAGE]: 'cols', [MARK]: 'cols', [RECOMMEND]: 'graph', [PROFILE]: 'docs', [EDIT_PROFILE]: 'docs' }),
    keyValue('kv', [1920, 855], 'Sessions KV'),
    columnar('cols', [1920, 1005], { batchLoader: true }, 'Marks Columnar'),
    graphDb('graph', [1920, 1155], 'Friends Graph'),
    documentDb('docs', [1920, 1305], {}, 'Profile Docs'),
  ],
  links: [wire('campus', 'api'), wire('api', 'kv'), wire('api', 'cols'), wire('api', 'graph'), wire('api', 'docs')],
};

/** Requests a second per workload, turned into shares of their total. */
function mix(counts: { sessions: number; averages: number; marks: number; recommend: number; profiles: number; edits: number }): MixEntry[] {
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return [
    { kind: 'read', share: counts.sessions / total, endpoint: SESSION, query: [{ table: 'sessions', by: 'id' }] },
    { kind: 'read', share: counts.averages / total, endpoint: AVERAGE, scanRows: 10_000_000, query: [{ table: 'marks' }] },
    { kind: 'write', share: counts.marks / total, endpoint: MARK, query: [{ table: 'marks', insert: true }] },
    // Friends of friends of friends: on SQL the third level is a self-join by the unindexed side.
    { kind: 'read', share: counts.recommend / total, endpoint: RECOMMEND, depth: 3, query: [{ table: 'friends', by: 'user_id' }, { table: 'friends', by: 'user_id' }, { table: 'friends', by: 'friend_id' }] },
    { kind: 'read', share: counts.profiles / total, endpoint: PROFILE, query: [{ table: 'profiles', by: 'id' }] },
    { kind: 'write', share: counts.edits / total, endpoint: EDIT_PROFILE, query: [{ table: 'profiles', by: 'id', update: true }] },
  ];
}
const BASE = { sessions: 1000, averages: 2, marks: 5, recommend: 20, profiles: 56, edits: 24 };
const BOSS = { ...BASE, averages: 20, marks: 100 };
const rate = (counts: typeof BASE): number => Object.values(counts).reduce((sum, n) => sum + n, 0);

export const fourSpecialists: LevelSpec = {
  id: '3.3',
  world: 3,
  title: 'Four Specialists',
  brief: ['Sessions, averages, friends of friends, profiles. One database for all of it.', 'Give each its specialist. Watch which column lights up.'],
  durationS: 180,
  board: broken,
  toolbox: { nodes: ['key-value', 'columnar', 'graph-db', 'document-db', 'sql-db'], actions: ['setTier'] },
  wave: { keyframes: [{ t: 0, rps: rate(BASE) }], mix: mix(BASE) },
  // Dashboard refresh plus the marks upload: averages x10 and marks writes x20 for 30 s. Row-at-a-time writes choke the columnar store unless they are batched.
  chaos: [{ at: 90, type: 'mixShift', mix: mix(BOSS), multiplier: rate(BOSS) / rate(BASE), durationS: 30, label: 'Dashboard refresh + marks upload', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 1300 },
  brokenFailsOn: ['latency', 'availability'],
  solution: { board: specialists, actions: [] },
};
