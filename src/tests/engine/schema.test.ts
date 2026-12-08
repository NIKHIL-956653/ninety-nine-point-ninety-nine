import { describe, expect, it } from 'vitest';
import { Status } from '../../engine/core/Request';
import { Rng } from '../../engine/core/Rng';
import { admit, deletion } from '../../engine/data/Constraints';
import { C_IDX_MS, C_SCAN_MS, planMs, writeUnits } from '../../engine/data/QueryCost';
import { Schema, type SchemaSpec } from '../../engine/data/Schema';
import { DELETE_MS_PER_ROW } from '../../engine/data/Deletes';
import { ALTER_LOCK_MS, ONLINE_WRITE_COST } from '../../engine/data/Migration';
import { createSimulation } from '../../engine/index';
import { SQL_BASE_MS, SqlDbNode } from '../../engine/nodes/SqlDbNode';
import type { MixEntry } from '../../levels/schema/WaveSpec';
import { app, client, db, flatWave, level, play, request, wires } from './fixtures';

/** A blog: users have posts, posts have comments. Nothing indexed but the keys. */
const blog = (): SchemaSpec => ({
  tables: [
    { name: 'users', rows: 10_000, columns: [{ name: 'id', pk: true }, { name: 'email', unique: true }, { name: 'name' }] },
    { name: 'posts', rows: 50_000, columns: [{ name: 'id', pk: true }, { name: 'user_id', ref: 'users', onDelete: 'cascade' }] },
    { name: 'comments', rows: 400_000, columns: [{ name: 'id', pk: true }, { name: 'post_id', ref: 'posts', nullCounter: 'orphans' }, { name: 'user_id', ref: 'users', onDelete: 'set-null' }] },
  ],
  fixes: [{ id: 'readModel', label: 'Read model', tables: [{ name: 'post_pages', rows: 50_000, columns: [{ name: 'post_id', pk: true }] }] }],
});

describe('query cost from the schema (blueprint 2.4)', () => {
  it('a lookup by a key hops log2 N levels; by anything else, or with no filter, it sweeps N rows', () => {
    const schema = new Schema(blog());
    expect(planMs(schema, [{ table: 'users', by: 'id' }])).toBeCloseTo(SQL_BASE_MS + C_IDX_MS * Math.log2(10_000), 6);
    expect(planMs(schema, [{ table: 'users', by: 'name' }])).toBeCloseTo(SQL_BASE_MS + C_SCAN_MS * 10, 6);
    expect(planMs(schema, [{ table: 'users' }])).toBeCloseTo(SQL_BASE_MS + C_SCAN_MS * 10, 6);
  });

  it('a join is one more table touched, and an index turns its sweep into a hop; fat rows sweep slower', () => {
    const schema = new Schema(blog());
    const join = [{ table: 'users', by: 'id' }, { table: 'posts', by: 'user_id' }, { table: 'comments', by: 'post_id' }];
    const before = planMs(schema, join);
    expect(before).toBeGreaterThan(C_SCAN_MS * 450); // posts and comments both swept
    schema.table('posts')?.column('user_id')?.patch({ indexed: true });
    schema.table('comments')?.column('post_id')?.patch({ indexed: true });
    expect(planMs(schema, join)).toBeLessThan(SQL_BASE_MS + 3 * C_IDX_MS * 19);
    const fat = new Schema({ tables: [{ name: 'contents', rows: 1000, rowBytes: 2000, columns: [{ name: 'id', pk: true }] }] });
    expect(planMs(fat, [{ table: 'contents' }])).toBeCloseTo(SQL_BASE_MS + C_SCAN_MS * 20, 6);
  });

  it('a write pays per table it inserts into, plus 10% per secondary index; a fix swaps the plan and drops tables', () => {
    const schema = new Schema(blog());
    expect(writeUnits(schema, [{ table: 'posts', insert: true }])).toBe(1);
    expect(writeUnits(schema, [{ table: 'users', insert: true }])).toBeCloseTo(1.1, 6); // email is unique: an index
    expect(schema.apply('readModel')).toBe(true);
    expect(schema.apply('readModel')).toBe(false);
    expect(planMs(schema, [{ table: 'post_pages', by: 'post_id' }])).toBeLessThan(SQL_BASE_MS + 2);
    expect(schema.lint()).toEqual([]);
  });

  it('an unindexed table gets slower as it grows, in the node itself', () => {
    const node = new SqlDbNode({ id: 'db', tier: 'XL', monthlyCost: 0, schema: blog() }, undefined);
    const probe = () => node.store?.work(request({ query: [{ table: 'users', by: 'name' }] }), 1) ?? 0;
    const before = probe();
    node.store?.grow('users', 10_000, 0, 10);
    for (let tick = 0; tick < 10; tick++) node.step(tick, new Rng(1));
    expect(probe()).toBeCloseTo(before * 2 - SQL_BASE_MS / SQL_BASE_MS, 3);
  });
});

describe('constraints and deletes', () => {
  it('a constraint bounces, a DEFAULT heals a null, and nothing stores corrupt', () => {
    const schema = new Schema(blog());
    const users = schema.table('users');
    if (!users) throw new Error('no users');
    expect(admit(users, ['unique'])).toBe('bounce'); // email is unique
    expect(admit(users, ['notNull'])).toBe('corrupt');
    users.column('name')?.patch({ default: true });
    expect(admit(users, ['notNull'])).toBe('heal');
    users.column('name')?.patch({ notNull: true });
    expect(admit(users, ['notNull'])).toBe('bounce');
    expect(admit(users, undefined)).toBe('ok');
  });

  it('NO ACTION refuses a delete with children; CASCADE removes them all the way down; SET NULL keeps them and counts', () => {
    const schema = new Schema(blog());
    schema.table('posts')?.column('user_id')?.patch({ onDelete: 'no-action' });
    expect(deletion(schema, 'users').refused).toBe(true);
    schema.table('posts')?.column('user_id')?.patch({ onDelete: 'cascade' });
    expect(deletion(schema, 'users').refused).toBe(true); // comments.post_id is still NO ACTION
    schema.table('comments')?.column('post_id')?.patch({ onDelete: 'cascade' });
    const celebrity = deletion(schema, 'users', { posts: 50_000, comments: 400_000 });
    expect(celebrity).toMatchObject({ refused: false, cascaded: 450_000 });
    schema.table('comments')?.column('post_id')?.patch({ onDelete: 'set-null' });
    const nulled = deletion(schema, 'users', { posts: 50_000, comments: 400_000 });
    expect(nulled.cascaded).toBe(50_000);
    expect(nulled.counters.get('orphans')).toBe(400_000);
  });

  it('a synchronous cascade locks the whole database for its duration; Async Delete turns it into a backlog instead', () => {
    const make = (asyncDelete: boolean) => {
      const node = new SqlDbNode({ id: 'db', tier: 'L', monthlyCost: 0, asyncDelete, schema: blog() }, undefined);
      node.store?.schema.table('posts')?.column('user_id')?.patch({ onDelete: 'cascade' });
      node.store?.schema.table('comments')?.column('post_id')?.patch({ onDelete: 'cascade' });
      return node;
    };
    const sync = make(false);
    sync.store?.deleteRow('users', { posts: 50_000, comments: 400_000 }, 0, 0);
    expect(sync.store?.lockUntilMs).toBeCloseTo(450_000 * DELETE_MS_PER_ROW, 3);
    sync.step(1, new Rng(1));
    expect(sync.locked).toBe(true);
    expect(sync.effectiveRPS).toBe(0);
    const later = make(true);
    later.store?.deleteRow('users', { posts: 50_000, comments: 400_000 }, 0, 0);
    later.step(1, new Rng(1));
    expect(later.locked).toBe(false);
    expect(later.store?.backlog).toBeGreaterThan(400_000);
    expect(later.effectiveRPS).toBeLessThan(later.maxRPS);
  });

  it('in a run: bad writes bounce as 400 with the constraint on, store corrupt without it, and then reads of them fail with 500', () => {
    const mix: MixEntry[] = [
      { kind: 'read', share: 0.8, endpoint: 'GET /users/{id}', query: [{ table: 'users', by: 'id' }] },
      { kind: 'write', share: 0.2, endpoint: 'POST /users', query: [{ table: 'users', insert: true, violates: ['notNull'] }] },
    ];
    const schema = (notNull: boolean): SchemaSpec => ({ tables: [{ name: 'users', rows: 1000, columns: [{ name: 'id', pk: true }, { name: 'name', notNull }] }] });
    const bench = (notNull: boolean) => level({ board: { nodes: [client(), app(), db('db', { tier: 'M', schema: schema(notNull) })], links: wires('src>app', 'app>db') }, wave: flatWave(100, mix), durationS: 30 });
    const off = createSimulation(bench(false));
    const offPlay = play(off);
    expect(off.telemetry.counters.get('corruptRows')).toBeGreaterThan(550);
    expect(offPlay.by(Status.ServerError)).toBeGreaterThan(200); // reads that met a corrupt row
    const on = createSimulation(bench(true));
    const onPlay = play(on);
    expect(on.telemetry.counters.get('corruptRows') ?? 0).toBe(0);
    expect(onPlay.by(Status.BadRequest)).toBeGreaterThan(550);
    expect(onPlay.by(Status.ServerError)).toBe(0);
    expect(on.sla.verdict().failed).not.toContain('availability'); // a 400 on an endpoint nobody required is not a failure
  });

  it('a refused delete is a 409 at the door and counts; a cascade inside a request locks the database', () => {
    const mix: MixEntry[] = [
      { kind: 'read', share: 0.9, endpoint: 'GET /users/{id}', query: [{ table: 'users', by: 'id' }] },
      { kind: 'write', share: 0.1, endpoint: 'DELETE /users/{id}', query: [{ table: 'users', by: 'id', delete: true }] },
    ];
    const bench = (rule: 'no-action' | 'cascade') => {
      const spec = blog();
      for (const table of spec.tables) for (const column of table.columns) if (column.ref) column.onDelete = rule;
      return level({ board: { nodes: [client(), app(), db('db', { tier: 'L', schema: spec })], links: wires('src>app', 'app>db') }, wave: flatWave(100, mix), durationS: 20 });
    };
    const refused = createSimulation(bench('no-action'));
    const refusedPlay = play(refused);
    expect(refusedPlay.by(Status.Conflict)).toBeGreaterThan(150);
    expect(refused.telemetry.counters.get('complianceViolations')).toBeGreaterThan(150);
    const cascading = createSimulation(bench('cascade'));
    play(cascading);
    expect(cascading.events.some((event) => event.code === 'TABLE_LOCK')).toBe(true);
    expect(cascading.telemetry.counters.get('complianceViolations') ?? 0).toBe(0);
  });

  it('ALTER TABLE locks the database for 20 s; an online migration copies for its duration at three times the write cost; the column lands when done', () => {
    const make = (online: boolean) => new SqlDbNode({ id: 'db', tier: 'L', monthlyCost: 0, onlineMigration: online, schema: blog() }, undefined);
    const video = request({ kind: 'write', fields: ['video'], query: [{ table: 'posts', insert: true }] });
    const locking = make(false);
    locking.store?.alter('posts', 'video', 30, 0, 0);
    locking.step(1, new Rng(1));
    expect(locking.locked).toBe(true);
    expect(locking.store?.lockUntilMs).toBe(ALTER_LOCK_MS);
    const online = make(true);
    const plain = online.store?.work(video, 1) ?? 0;
    expect(online.store?.refusal(video, 0)).toBe(Status.BadRequest); // no video column yet
    online.store?.alter('posts', 'video', 30, 0, 0);
    online.step(1, new Rng(1));
    expect(online.locked).toBe(false);
    expect(online.store?.migration.copying).toBe(true);
    expect(online.store?.work(video, 1)).toBeCloseTo(1 + (plain - 1) * ONLINE_WRITE_COST, 6); // the write part triples, s_0 does not
    expect(online.store?.refusal(video, 1000)).toBe(Status.BadRequest); // still no column until cutover
    online.step(601, new Rng(1)); // 30.05 s in
    expect(online.store?.migration.copying).toBe(false);
    expect(online.store?.schema.table('posts')?.column('video')).toBeDefined();
    expect(online.store?.refusal(video, 31_000)).toBeUndefined();
    expect(online.store?.work(video, 1)).toBeCloseTo(plain, 6);
  });
});
