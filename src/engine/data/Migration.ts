import { Column, type Schema } from './Schema';

/**
 * A schema change on a live table (level 3.2). ALTER TABLE takes an exclusive lock for as long as
 * it runs: nothing is served. An online migration builds a shadow table instead: every write goes
 * to both copies while the rows are back-filled, so writes cost three times as much for the copy's
 * duration, and nothing locks. Either way the new column exists only once the change is done.
 */

/** Writes cost this much more while a shadow table is being filled. */
export const ONLINE_WRITE_COST = 3;
/** An exclusive ALTER TABLE lock lasts this long, whatever the level asked the copy to take. */
export const ALTER_LOCK_MS = 20_000;

export interface Pending { table: string; column: string; doneMs: number; online: boolean }

export class Migration {
  online = false;
  pending: Pending | undefined;

  /** Starts the change: a lock (the caller sets it from `lockMs`) or a copy. Returns how long the lock lasts, 0 when online. */
  alter(table: string, column: string, copyMs: number, nowMs: number): number {
    this.pending = { table, column, doneMs: nowMs + (this.online ? copyMs : ALTER_LOCK_MS), online: this.online };
    return this.online ? 0 : ALTER_LOCK_MS;
  }

  /** Once per tick: when the change is done, the column lands on the table. */
  settle(schema: Schema, nowMs: number): void {
    const { pending } = this;
    if (!pending || nowMs < pending.doneMs) return;
    schema.table(pending.table)?.columns.push(new Column({ name: pending.column }));
    this.pending = undefined;
  }

  /** The copy is running: writes pay for both tables. */
  get copying(): boolean { return this.pending?.online === true; }
  get writeCost(): number { return this.copying ? ONLINE_WRITE_COST : 1; }
  /** Seconds the copy or the lock still has to run. */
  remainingS(nowMs: number): number { return this.pending ? Math.max(0, (this.pending.doneMs - nowMs) / 1000) : 0; }
}
