import { type Deletion, applyDeletion, deletion } from './Constraints';
import type { SqlStore } from './SqlStore';

/**
 * What a delete does to the store (level 2.5): a refused one counts; a cascade removes its rows,
 * then either holds the table lock for as long as the rows take, or hands them to the background
 * job that chews through them in small batches.
 */

/** A synchronous cascade holds the table lock this long per row: 450,000 rows is 25 seconds. */
export const DELETE_MS_PER_ROW = 0.055;
/** Async Delete: a background job removes rows in batches of 200, ten batches a second, each holding the lock for its 11 ms. */
export const ASYNC_ROWS_PER_S = 2000;
export const ASYNC_LOCK_SHARE = (10 * 200 * DELETE_MS_PER_ROW) / 1000;

/** Deletes one row of `table` with exactly these rows under it (the average when not given). */
export function runDelete(store: SqlStore, table: string, children: Record<string, number>, atMs: number, tick: number): Deletion {
  const done = deletion(store.schema, table, children);
  if (done.refused) {
    store.emit(tick, 'warn', 'INTEGRITY', { counter: store.counters.refused, count: 1 });
    return done;
  }
  applyDeletion(store.schema, done);
  for (const [counter, count] of done.counters) store.emit(tick, 'warn', 'INTEGRITY', { counter, count });
  if (done.cascaded === 0) return done;
  if (store.asyncDelete) store.backlog += done.cascaded;
  else {
    store.lockUntilMs = Math.max(store.lockUntilMs, atMs) + done.cascaded * DELETE_MS_PER_ROW;
    store.emit(tick, 'warn', 'TABLE_LOCK', { table, rows: done.cascaded, ms: Math.round(done.cascaded * DELETE_MS_PER_ROW) });
  }
  return done;
}
