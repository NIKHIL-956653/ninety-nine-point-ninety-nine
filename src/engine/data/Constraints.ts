import type { Schema, Table, Violation } from './Schema';

/**
 * The last line of defense (blueprint 2.4, levels 2.4 and 2.5): what the database does with a
 * write that breaks a rule, and what a delete does to the rows that point at the deleted one.
 */

/** 'bounce': a constraint refused it at the door. 'heal': a DEFAULT filled the gap. 'corrupt': stored wrong. */
export type Admission = 'ok' | 'bounce' | 'heal' | 'corrupt';

export function admit(table: Table, violates: readonly Violation[] | undefined): Admission {
  if (!violates?.length) return 'ok';
  if (violates.some((violation) => table.enforces(violation))) return 'bounce';
  if (violates.every((violation) => violation === 'notNull') && table.defaults) return 'heal';
  return 'corrupt';
}

/** What one delete did, or would do, to the rows below it. */
export interface Deletion {
  /** A NO ACTION or RESTRICT child still points here: the delete is refused and nothing changes. */
  refused: boolean;
  /** Rows removed by CASCADE, all levels down. */
  cascaded: number;
  /** Rows kept with their reference nulled by SET NULL. */
  nulled: number;
  /** Per-column null counters that climbed, and by how much. */
  counters: Map<string, number>;
  /** Rows removed per table, the parent row included. */
  removed: Map<string, number>;
}

/** Child rows per parent row, when the level does not say: the average. */
const perParent = (child: Table, parent: Table): number => (parent.rows > 0 ? child.rows / parent.rows : 0);

/**
 * Follows every reference to `table` down the schema. `children` gives the exact rows under this
 * parent per child table (a celebrity's posts); other tables get the average.
 */
export function deletion(schema: Schema, table: string, children: Readonly<Record<string, number>> = {}, parents = 1): Deletion {
  const out: Deletion = { refused: false, cascaded: 0, nulled: 0, counters: new Map(), removed: new Map() };
  const parent = schema.table(table);
  if (!parent) return out;
  out.removed.set(table, parents);
  for (const { table: child, column } of schema.references(table)) {
    const rows = children[child.name] ?? perParent(child, parent) * parents;
    if (rows <= 0) continue;
    switch (column.onDelete) {
      case 'no-action':
      case 'restrict':
        out.refused = true;
        break;
      case 'cascade': {
        const below = deletion(schema, child.name, children, rows);
        out.refused ||= below.refused;
        out.cascaded += rows + below.cascaded;
        out.nulled += below.nulled;
        for (const [name, count] of below.counters) out.counters.set(name, (out.counters.get(name) ?? 0) + count);
        for (const [name, count] of below.removed) out.removed.set(name, (out.removed.get(name) ?? 0) + count);
        break;
      }
      case 'set-null':
        out.nulled += rows;
        if (column.nullCounter) out.counters.set(column.nullCounter, (out.counters.get(column.nullCounter) ?? 0) + rows);
        break;
    }
  }
  if (out.refused) return { refused: true, cascaded: 0, nulled: 0, counters: new Map(), removed: new Map() };
  return out;
}

/** Takes the rows a deletion removed off the schema. */
export function applyDeletion(schema: Schema, done: Deletion): void {
  for (const [name, count] of done.removed) {
    const table = schema.table(name);
    if (table) table.rows = Math.max(0, table.rows - count);
  }
}
