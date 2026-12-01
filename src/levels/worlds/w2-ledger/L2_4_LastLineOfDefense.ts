import type { SchemaSpec } from '../../../engine/data/Schema';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { Action, BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 2.4 Last Line of Defense. Concept: constraints (NOT NULL, UNIQUE, CHECK, FOREIGN KEY, DEFAULT)
 * keep the data whole no matter which program writes it.
 *
 * Broken board: the API validates its input, but an Admin Script writes straight to the database:
 * duplicate emails, posts for a user who does not exist, empty names, an age of 16, negative
 * balances. Each lands as a corrupt row, and every later read that meets one fails with 500.
 * Logins look up users by email, which without UNIQUE is not even an index.
 *
 * Numbers that differ from the blueprint: 300 RPS of users, not 400, so a Medium database fits.
 */

const GET_USER = 'GET /users/{id}';
const LOGIN = 'POST /login';
const SIGNUP = 'POST /users';
const GET_POST = 'GET /posts/{id}';
const ADMIN = 'admin';

const schema = (): SchemaSpec => ({
  tables: [
    { name: 'users', rows: 5000, columns: [{ name: 'id', pk: true }, { name: 'email' }, { name: 'name' }, { name: 'age' }, { name: 'balance' }] },
    { name: 'posts', rows: 30_000, columns: [{ name: 'id', pk: true }, { name: 'user_id', ref: 'users', indexed: true }, { name: 'body' }] },
  ],
});

const board: BoardSpec = {
  nodes: [
    client('members', [1632, 960], { users: 600 }, 'Members'),
    client(ADMIN, [1632, 1260], { share: 1 / 15, mix: adminMix() }, 'Admin Script'),
    appServer('api', [1920, 960], 'M', { routes: [{ endpoint: GET_USER }, { endpoint: LOGIN }, { endpoint: SIGNUP }, { endpoint: GET_POST }] }, 'API'),
    sqlDb('db', [2208, 1080], 'M', { schema: schema() }, 'Members DB'),
  ],
  links: [wire('members', 'api'), wire('api', 'db'), wire(ADMIN, 'db')],
};

const mix: MixEntry[] = [
  { kind: 'read', share: 0.65, endpoint: GET_USER, query: [{ table: 'users', by: 'id' }] },
  { kind: 'read', share: 0.05, endpoint: LOGIN, query: [{ table: 'users', by: 'email' }] },
  { kind: 'write', share: 0.1, endpoint: SIGNUP, query: [{ table: 'users', insert: true }] },
  { kind: 'read', share: 0.2, endpoint: GET_POST, query: [{ table: 'posts', by: 'id' }, { table: 'users', by: 'id' }] },
];

/** Twenty writes a second, every one of them wrong in its own way. Not the users' traffic: never scored. */
function adminMix(): MixEntry[] {
  const bad = (endpoint: string, table: string, violates: ('unique' | 'notNull' | 'check' | 'fk')[]): MixEntry => ({ kind: 'write', share: 0.2, endpoint, unscored: true, query: [{ table, insert: true, violates }] });
  return [bad('INSERT users (duplicate email)', 'users', ['unique']), bad('INSERT posts (user 99)', 'posts', ['fk']), bad('INSERT users (empty name)', 'users', ['notNull']), bad('INSERT users (age 16)', 'users', ['check']), bad('INSERT users (negative balance)', 'users', ['check'])];
}

const constrain = (table: string, name: string, set: Record<string, boolean>): Action => ({ tick: 0, nodeId: 'db', type: 'reconfigure', patch: { column: { table, name, set } } });

export const lastLineOfDefense: LevelSpec = {
  id: '2.4',
  world: 2,
  title: 'Last Line of Defense',
  brief: ['The API checks every field. The admin script skips the API.', 'Purple rows. Put the rules where every writer has to pass.'],
  durationS: 180,
  board,
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'], schema: ['constraints'] },
  wave: { keyframes: [{ t: 0, rps: 300 }], mix },
  // The intern runs the migration script: twenty times the bad writes for twenty seconds.
  chaos: [{ at: 90, type: 'trafficSpike', target: ADMIN, multiplier: 20, durationS: 20, label: 'Intern runs the migration script', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 350, integrity: { corruptRows: 0 } },
  brokenFailsOn: ['availability', 'integrity'],
  // UNIQUE email (which also makes logins a hop), NOT NULL name, CHECK on age and balance, FOREIGN KEY on posts.user_id.
  solution: {
    actions: [constrain('users', 'email', { unique: true }), constrain('users', 'name', { notNull: true }), constrain('users', 'age', { check: true }), constrain('users', 'balance', { check: true }), constrain('posts', 'user_id', { fk: true })],
  },
};
