import { type Schema, THIN_ROW_BYTES, type Table, type Violation } from './Schema';

/**
 * Query cost from the schema (blueprint 2.4): S_q = s_0 + Σ_tables (indexed ? c_idx · log2 N : c_scan · N/1000 · rowBytes/100).
 * A join is one more table touched. N is live, so an unindexed table gets slower as writes land.
 */

/** s_0: every query pays this, and it is the unit the database's capacity is counted in. */
export const S0_MS = 2;
/** c_idx per tree level. The blueprint's 0.3 ms makes a 10,000-row lookup cost two plain reads; 0.1 keeps one tier of headroom. */
export const C_IDX_MS = 0.1;
/** c_scan per 1,000 thin rows. */
export const C_SCAN_MS = 2;

/** One table a query touches. No `by`: the whole table is swept. A write names what it does to the rows. */
export interface Touch {
  table: string;
  /** The column it looks rows up by. Fast only if that column is a key or indexed. */
  by?: string;
  insert?: boolean;
  /** A write to rows already there: priced as a write, checked against the constraints, no growth. */
  update?: boolean;
  delete?: boolean;
  /** What a bad write breaks. The table bounces it if it enforces the rule, stores it corrupt if not. */
  violates?: Violation[];
  /** Integrity counter a corrupt store of this write climbs. Default 'corruptRows'. */
  counter?: string;
}

export type Plan = readonly Touch[];

/** What one touch costs on this schema, in ms. An unknown table is free: the fix that removed it also moved the query. */
export function touchMs(schema: Schema, touch: Touch): number {
  const table = schema.table(touch.table);
  if (!table) return 0;
  if (touch.insert || touch.update || touch.delete) return 0; // writes are priced by the node's write ceiling, plus index upkeep
  return seekMs(table, touch.by);
}

/** A lookup hops log2 N levels; anything else sweeps N rows, slower the fatter they are. */
export function seekMs(table: Table, by: string | undefined): number {
  const column = by === undefined ? undefined : table.column(by);
  if (column?.fast) return C_IDX_MS * Math.log2(Math.max(2, table.rows));
  return (C_SCAN_MS * (table.rows / 1000) * table.rowBytes) / THIN_ROW_BYTES;
}

/** Whether a touch hops (true) or sweeps (false). Undefined for a write or a table that is gone. */
export function hops(schema: Schema, touch: Touch): boolean | undefined {
  const table = schema.table(touch.table);
  if (!table || touch.insert || touch.update || touch.delete) return undefined;
  return (touch.by !== undefined && table.column(touch.by)?.fast) ?? false;
}

/** Read cost of a whole plan, in ms, s_0 included. */
export function planMs(schema: Schema, plan: Plan): number {
  let ms = S0_MS;
  for (const touch of plan) ms += touchMs(schema, touch);
  return ms;
}

/** Inserts a plan makes, each weighted by the indexes it must also update: the write amplification. */
export function writeUnits(schema: Schema, plan: Plan): number {
  let units = 0;
  for (const touch of plan) {
    if (!touch.insert && !touch.update && !touch.delete) continue;
    const table = schema.table(touch.table);
    units += 1 + (table?.secondaryIndexes ?? 0) * INDEX_UPKEEP;
  }
  return units;
}
/** Each secondary index costs a write this much more. */
export const INDEX_UPKEEP = 0.1;

/** The plan a request runs: the first alternative whose fix the schema has applied, else the default. */
export function planFor(schema: Schema, query: Plan | undefined, alternatives: Record<string, Plan> | undefined): Plan | undefined {
  if (alternatives) for (const [fix, plan] of Object.entries(alternatives)) if (schema.applied.has(fix)) return plan;
  return query;
}
