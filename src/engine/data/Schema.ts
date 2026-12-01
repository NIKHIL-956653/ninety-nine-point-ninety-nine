/**
 * A SQL database's schema (blueprint 2.4, World 2): tables of rows, columns with keys, indexes
 * and constraints, and the named fixes a level lets the player apply. Query cost is read off it.
 */

export type DeleteRule = 'no-action' | 'restrict' | 'cascade' | 'set-null';
/** What a bad insert breaks. A table enforces the ones its columns declare. */
export type Violation = 'notNull' | 'unique' | 'check' | 'fk';

export interface ColumnSpec {
  name: string;
  /** The primary key: unique and indexed. */
  pk?: boolean;
  indexed?: boolean;
  /** The table this column points at. `fk` says the database enforces the reference. */
  ref?: string;
  fk?: boolean;
  /** What happens to this row when the referenced row is deleted. Default 'no-action'. */
  onDelete?: DeleteRule;
  /** An integrity counter that climbs when a delete nulls this column (comments left without a post). */
  nullCounter?: string;
  notNull?: boolean;
  unique?: boolean;
  check?: boolean;
  /** A default fills an empty field, so a null never lands. */
  default?: boolean;
}

export interface TableSpec {
  name: string;
  rows: number;
  /** Bytes per row. Default 100: a thin row. A media blob makes a fat one. */
  rowBytes?: number;
  columns: ColumnSpec[];
}

/** A change of shape the player can apply once: tables added (replacing any of the same name) and tables dropped. */
export interface SchemaFix {
  id: string;
  label: string;
  tables?: TableSpec[];
  drop?: string[];
}

export interface SchemaSpec {
  tables: TableSpec[];
  fixes?: SchemaFix[];
}

/** A thin row: what c_scan is priced for. */
export const THIN_ROW_BYTES = 100;

export class Column {
  readonly name: string;
  pk: boolean;
  indexed: boolean;
  ref: string | undefined;
  fk: boolean;
  onDelete: DeleteRule;
  nullCounter: string | undefined;
  notNull: boolean;
  unique: boolean;
  check: boolean;
  default: boolean;

  constructor(spec: ColumnSpec) {
    this.name = spec.name;
    [this.pk, this.indexed, this.ref, this.fk] = [spec.pk ?? false, spec.indexed ?? false, spec.ref, spec.fk ?? false];
    [this.onDelete, this.nullCounter, this.notNull, this.unique] = [spec.onDelete ?? 'no-action', spec.nullCounter, spec.notNull ?? false, spec.unique ?? false];
    [this.check, this.default] = [spec.check ?? false, spec.default ?? false];
  }

  /** A lookup by this column hops down a tree instead of sweeping the table. */
  get fast(): boolean { return this.pk || this.indexed || this.unique; }

  /** Live edit from the Schema panel. */
  patch(changes: Partial<ColumnSpec>): void {
    Object.assign(this, changes);
  }
}

export class Table {
  readonly name: string;
  rows: number;
  readonly rowBytes: number;
  readonly columns: Column[];
  /** Rows stored with a field missing or wrong: a later read of one fails. */
  corrupt = 0;

  constructor(spec: TableSpec) {
    this.name = spec.name;
    this.rows = spec.rows;
    this.rowBytes = spec.rowBytes ?? THIN_ROW_BYTES;
    this.columns = spec.columns.map((column) => new Column(column));
  }

  column(name: string): Column | undefined { return this.columns.find((column) => column.name === name); }
  get primaryKey(): Column | undefined { return this.columns.find((column) => column.pk); }
  /** Indexes a write must also update: everything fast that is not the primary key. */
  get secondaryIndexes(): number { return this.columns.filter((column) => column.fast && !column.pk).length; }

  /** Whether this table bounces a bad insert of that kind. */
  enforces(violation: Violation): boolean {
    const on = (flag: (column: Column) => boolean): boolean => this.columns.some(flag);
    return violation === 'notNull' ? on((c) => c.notNull) : violation === 'unique' ? on((c) => c.unique) : violation === 'check' ? on((c) => c.check) : on((c) => c.fk);
  }
  /** A default fills the field a null would have left empty. */
  get defaults(): boolean { return this.columns.some((column) => column.default); }
}

export class Schema {
  readonly tables = new Map<string, Table>();
  readonly fixes: readonly SchemaFix[];
  readonly applied = new Set<string>();

  constructor(spec: SchemaSpec) {
    for (const table of spec.tables) this.tables.set(table.name, new Table(table));
    this.fixes = spec.fixes ?? [];
  }

  table(name: string): Table | undefined { return this.tables.get(name); }

  /** Applies a named fix once. Returns false for an unknown or already applied fix. */
  apply(fixId: string): boolean {
    const fix = this.fixes.find((candidate) => candidate.id === fixId);
    if (!fix || this.applied.has(fixId)) return false;
    for (const name of fix.drop ?? []) this.tables.delete(name);
    for (const table of fix.tables ?? []) this.tables.set(table.name, new Table(table));
    this.applied.add(fixId);
    return true;
  }

  /** Columns in other tables that point at `table`: its children, for deletes. */
  references(table: string): { table: Table; column: Column }[] {
    const refs: { table: Table; column: Column }[] = [];
    for (const child of this.tables.values()) for (const column of child.columns) if (column.ref === table) refs.push({ table: child, column });
    return refs;
  }

  /** Naming conventions, as a passive badge: plural table names, singular column names. */
  lint(): string[] {
    const notes: string[] = [];
    for (const table of this.tables.values()) {
      if (!table.name.endsWith('s')) notes.push(`${table.name}: table names are plural`);
      for (const column of table.columns) if (column.name.endsWith('s') && !column.name.endsWith('ss')) notes.push(`${table.name}.${column.name}: column names are singular`);
    }
    return notes;
  }
}
