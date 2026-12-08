import { type Request, Status } from '../core/Request';
import type { Rng } from '../core/Rng';
import { TICK_MS, perTick } from '../core/Tick';
import type { LogFields, LogLevel } from '../metrics/LogEvents';
import type { StepResult } from '../nodes/NodeBase';
import { admit, type Deletion, deletion } from './Constraints';
import { ASYNC_LOCK_SHARE, ASYNC_ROWS_PER_S, runDelete } from './Deletes';
import { Migration } from './Migration';
import { type Plan, S0_MS, planFor, planMs, writeUnits } from './QueryCost';
import { type ColumnSpec, Schema, type SchemaSpec } from './Schema';

/**
 * A schema at run time (World 2): prices each request's plan, bounces what the constraints refuse,
 * lands inserts (healed or corrupt), runs deletes (cascade, refuse, lock or background job) and
 * grows tables under chaos. The SQL node owns one and asks it at each step.
 */

/** A live edit from the Schema panel: a column's flags, a named fix, the Async Delete or Online Migration switch. */
export interface SchemaPatch {
  column?: { table: string; name: string; set: Partial<ColumnSpec> };
  fix?: string;
  asyncDelete?: boolean;
  onlineMigration?: boolean;
}

/** Integrity counters the store climbs: refused deletes, and writes carrying a field the table does not have yet. */
export interface StoreCounters { refused: string; rejected: string }

export type Emit = (tick: number, level: LogLevel, code: 'INTEGRITY' | 'TABLE_LOCK', fields: LogFields) => void;

export class SqlStore {
  readonly schema: Schema;
  asyncDelete: boolean;
  readonly migration = new Migration();
  /** Table lock: nothing is served until this sim time (a synchronous cascade, an ALTER TABLE). */
  lockUntilMs = 0;
  /** Rows a background delete still has to remove: the slow fuse. */
  backlog = 0;
  /** The last plan served, for the internals view. */
  lastPlan: Plan | undefined;
  private readonly growth: { table: string; perTick: number; untilTick: number }[] = [];

  constructor(spec: SchemaSpec, asyncDelete: boolean, readonly counters: StoreCounters, readonly emit: Emit) {
    this.schema = new Schema(spec);
    this.asyncDelete = asyncDelete;
  }

  plan(request: Request): Plan | undefined {
    return planFor(this.schema, request.mix?.query, request.mix?.queryWith);
  }

  patch(patch: SchemaPatch): void {
    if (patch.asyncDelete !== undefined) this.asyncDelete = patch.asyncDelete;
    if (patch.onlineMigration !== undefined) this.migration.online = patch.onlineMigration;
    if (patch.fix !== undefined) this.schema.apply(patch.fix);
    if (patch.column) this.schema.table(patch.column.table)?.column(patch.column.name)?.patch(patch.column.set);
  }

  /** Work units a plan costs, in plain reads: hops and sweeps, plus each write at the write ceiling's price (more per index). */
  work(request: Request, writeCost: number): number | undefined {
    const plan = this.plan(request);
    if (!plan) return undefined;
    const writes = writeUnits(this.schema, plan) || (request.kind === 'write' ? 1 : 0);
    return request.weight * (planMs(this.schema, plan) / S0_MS + writes * writeCost * this.migration.writeCost);
  }

  /** A constraint bounces a bad write (400); a NO ACTION child refuses a delete (409, and the compliance counter climbs). Both at the door, for free. */
  refusal(request: Request, nowMs: number): Status | undefined {
    const plan = this.plan(request);
    for (const touch of plan ?? []) {
      const table = this.schema.table(touch.table);
      if (!table) continue;
      if ((touch.insert || touch.update) && admit(table, touch.violates) === 'bounce') return Status.BadRequest;
      // A field the table does not have yet (the migration has not landed): the row cannot be stored.
      if ((touch.insert || touch.update) && request.mix?.fields?.some((field) => !table.column(field))) {
        this.emit(Math.floor(nowMs / TICK_MS), 'warn', 'INTEGRITY', { counter: this.counters.rejected, count: request.weight });
        return Status.BadRequest;
      }
      if (touch.delete && deletion(this.schema, touch.table).refused) {
        this.emit(Math.floor(nowMs / TICK_MS), 'warn', 'INTEGRITY', { counter: this.counters.refused, count: request.weight });
        return Status.Conflict;
      }
    }
    return undefined;
  }

  /** Chaos: `table` gains rows evenly over the window (an import, a signup campaign). */
  grow(table: string, rows: number, fromTick: number, untilTick: number): void {
    this.growth.push({ table, perTick: rows / Math.max(1, untilTick - fromTick), untilTick });
  }

  /** Deletes one row of `table` with exactly these rows under it (the average when not given). Refusals count; cascades lock or queue. */
  deleteRow(table: string, children: Record<string, number>, atMs: number, tick: number): Deletion {
    return runDelete(this, table, children, atMs, tick);
  }

  /** Chaos: ALTER TABLE adds a column. A lock for 20 s, or a copy of `copyS` with no lock when Online Migration is on. */
  alter(table: string, column: string, copyS: number, nowMs: number, tick: number): void {
    const lockMs = this.migration.alter(table, column, copyS * 1000, nowMs);
    if (lockMs === 0) return;
    this.lockUntilMs = Math.max(this.lockUntilMs, nowMs) + lockMs;
    this.emit(tick, 'warn', 'TABLE_LOCK', { table, rows: this.schema.table(table)?.rows ?? 0, ms: lockMs });
  }

  /** Start of a tick: the disk's share left after the lock and the background job, this tick's growth, a migration that has landed. */
  factor(tick: number): number {
    this.migration.settle(this.schema, tick * TICK_MS);
    const factor = tick * TICK_MS < this.lockUntilMs ? 0 : this.backlog > 0 ? 1 - ASYNC_LOCK_SHARE : 1;
    this.backlog = Math.max(0, this.backlog - perTick(ASYNC_ROWS_PER_S));
    for (const g of this.growth) {
      const table = this.schema.table(g.table);
      if (table && tick < g.untilTick) table.rows += g.perTick;
    }
    return factor;
  }

  /** End of a tick: inserts land (healed, or corrupt and counted), deletes cascade, and a read that meets a corrupt row fails with 500. */
  commit(out: StepResult, tick: number, rng: Rng): void {
    const corrupt = new Map<string, number>();
    for (const served of [...out.served]) {
      const { request } = served;
      const plan = this.plan(request);
      if (!plan) continue;
      this.lastPlan = plan;
      let bad = 0;
      for (const touch of plan) {
        const table = this.schema.table(touch.table);
        if (!table) continue;
        if (touch.insert || touch.update) {
          if (touch.insert) table.rows += request.weight;
          if (admit(table, touch.violates) !== 'corrupt') continue;
          table.corrupt += request.weight;
          corrupt.set(touch.counter ?? 'corruptRows', (corrupt.get(touch.counter ?? 'corruptRows') ?? 0) + request.weight);
        } else if (touch.delete) this.deleteRow(touch.table, {}, served.exitMs, tick);
        else if (table.corrupt > 0 && request.kind !== 'write') {
          bad = Math.max(bad, Math.min(request.weight, rng.round((request.weight * table.corrupt) / Math.max(1, table.rows))));
        }
      }
      if (bad <= 0) continue;
      const failure = bad < request.weight ? request.fork(bad) : request;
      failure.complete(Status.ServerError, served.exitMs);
      out.failed.push(failure);
      if (failure === request) out.served.splice(out.served.indexOf(served), 1);
    }
    for (const [counter, count] of corrupt) this.emit(tick, 'warn', 'INTEGRITY', { counter, count });
  }
}
