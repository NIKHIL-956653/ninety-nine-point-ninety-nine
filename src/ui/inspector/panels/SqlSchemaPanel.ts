import type { EventBus } from '../../../app/EventBus';
import type { Column, DeleteRule, Table } from '../../../engine/data/Schema';
import { TICK_MS } from '../../../engine/core/Tick';
import { SqlDbNode } from '../../../engine/nodes/SqlDbNode';
import type { SchemaTool } from '../../../levels/schema/LevelSpec';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import { type Panel, label } from './Panel';
import { select } from './Traffic';

/**
 * The Schema panel (blueprint, World 2): every table with its live row count, and per column the
 * knobs the level allows: PRIMARY KEY and index, the constraints, the ON DELETE rule; then the
 * named fixes and Async Delete. Each click is a replayable action, applied live.
 */

const RULES: DeleteRule[] = ['no-action', 'restrict', 'cascade', 'set-null'];
const RULE_NAMES: Record<DeleteRule, string> = { 'no-action': 'NO ACTION', restrict: 'RESTRICT', cascade: 'CASCADE', 'set-null': 'SET NULL' };
type Flag = 'pk' | 'indexed' | 'notNull' | 'unique' | 'check' | 'default' | 'fk';
const FLAG_NAMES: Record<Flag, string> = { pk: 'PK', indexed: 'INDEX', notNull: 'NOT NULL', unique: 'UNIQUE', check: 'CHECK', default: 'DEFAULT', fk: 'FK' };

interface Chip { button: HTMLButtonElement; table: string; column: string; flag: Flag }
interface Rule { picker: HTMLSelectElement & { set(v: string): void }; table: string; column: string }

export class SqlSchemaPanel implements Panel {
  readonly element = el('div', { class: 'knob' });
  private chips: Chip[] = [];
  private rules: Rule[] = [];
  private counts = new Map<string, HTMLElement>();
  private fixes = new Map<string, HTMLButtonElement>();
  private readonly async = el('button', { class: 'btn action', type: 'button' });
  private readonly online = el('button', { class: 'btn action', type: 'button' });
  private built = '';
  private view: NodeView | undefined;

  constructor(private readonly bus: EventBus) {
    this.async.addEventListener('click', () => {
      const node = this.view?.node;
      if (node instanceof SqlDbNode && node.store) this.send({ asyncDelete: !node.store.asyncDelete });
    });
    this.online.addEventListener('click', () => {
      const node = this.view?.node;
      if (node instanceof SqlDbNode && node.store) this.send({ onlineMigration: !node.store.migration.online });
    });
  }

  render(view: NodeView): boolean {
    const { node, level, phase } = view;
    const tools = level.toolbox.schema ?? [];
    if (!(node instanceof SqlDbNode) || !node.store || tools.length === 0) return false;
    this.view = view;
    const { schema } = node.store;
    const key = [...schema.tables.values()].map((table) => `${table.name}:${table.columns.map((column) => column.name).join(',')}`).join('|') + `#${[...schema.applied].join(',')}`;
    if (this.built !== key) this.build(node, tools, key);
    const done = phase === 'done';
    for (const [name, count] of this.counts) count.textContent = `${Math.round(schema.table(name)?.rows ?? 0).toLocaleString('en-US')} rows`;
    for (const { button, table, column, flag } of this.chips) {
      const col = schema.table(table)?.column(column);
      const on = col?.[flag] === true;
      button.classList.toggle('active', on);
      // One primary key per table: the PK chip goes quiet once a table has one.
      button.disabled = done || (flag === 'pk' && !on && schema.table(table)?.primaryKey !== undefined);
    }
    for (const { picker, table, column } of this.rules) {
      picker.set(schema.table(table)?.column(column)?.onDelete ?? 'no-action');
      picker.disabled = done;
    }
    for (const [id, button] of this.fixes) {
      const applied = schema.applied.has(id);
      button.classList.toggle('active', applied);
      button.disabled = done || applied;
    }
    label(this.async, `Async Delete  ·  ${node.store.asyncDelete ? 'on' : 'off'}`);
    this.async.classList.toggle('active', node.store.asyncDelete);
    this.async.disabled = done;
    const { migration } = node.store;
    label(this.online, `Online Migration  ·  ${migration.online ? 'on' : 'off'}${migration.pending ? `  ·  ${migration.copying ? 'copying' : 'locked'} ${migration.remainingS(view.sim.tick * TICK_MS).toFixed(0)} s` : ''}`);
    this.online.classList.toggle('active', migration.online);
    this.online.disabled = done || migration.pending !== undefined;
    return true;
  }

  private build(node: SqlDbNode, tools: readonly SchemaTool[], key: string): void {
    this.built = key;
    this.chips = [];
    this.rules = [];
    this.counts = new Map();
    this.fixes = new Map();
    const { schema } = node.store ?? {};
    const rows: HTMLElement[] = [];
    for (const table of schema?.tables.values() ?? []) {
      const count = el('span', { class: 'knob-value' });
      this.counts.set(table.name, count);
      rows.push(el('div', { class: 'schema-table' }, el('b', {}, table.name), count));
      for (const column of table.columns) rows.push(this.columnRow(table, column, tools));
    }
    if (tools.includes('fixes')) {
      for (const fix of schema?.fixes ?? []) {
        const button = el('button', { class: 'btn action', type: 'button' }, fix.label);
        button.addEventListener('click', () => this.send({ fix: fix.id }));
        this.fixes.set(fix.id, button);
        rows.push(button);
      }
    }
    if (tools.includes('asyncDelete')) rows.push(this.async);
    if (tools.includes('migration')) rows.push(this.online);
    const lint = schema?.lint() ?? [];
    this.element.replaceChildren(el('div', { class: 'knob-title' }, 'Schema'), ...rows, ...(lint.length ? [el('p', { class: 'inspector-note' }, lint.join('  ·  '))] : []));
  }

  /** One column: its name (and what it points at), then the chips the level allows for it. */
  private columnRow(table: Table, column: Column, tools: readonly SchemaTool[]): HTMLElement {
    const flags: Flag[] = [];
    if (tools.includes('keys')) flags.push('pk', 'indexed');
    if (tools.includes('constraints')) flags.push(...(column.ref ? (['fk'] as Flag[]) : (['notNull', 'unique', 'check', 'default'] as Flag[])));
    const chips = flags.map((flag) => {
      const button = el('button', { class: 'btn chip', type: 'button' }, FLAG_NAMES[flag]);
      button.addEventListener('click', () => {
        const current = this.schemaColumn(table.name, column.name)?.[flag] === true;
        this.send({ column: { table: table.name, name: column.name, set: { [flag]: !current } } });
      });
      this.chips.push({ button, table: table.name, column: column.name, flag });
      return button;
    });
    const name = el('span', { class: 'field-label' }, column.name, column.ref ? el('i', {}, ` → ${column.ref}`) : undefined);
    const row = el('div', { class: 'schema-column' }, name, ...chips);
    if (column.ref && tools.includes('onDelete')) {
      const picker = select(RULES.map((rule) => ({ value: rule, label: `ON DELETE ${RULE_NAMES[rule]}` })), (value) => this.send({ column: { table: table.name, name: column.name, set: { onDelete: value as DeleteRule } } }));
      this.rules.push({ picker, table: table.name, column: column.name });
      row.append(picker);
    }
    return row;
  }

  private schemaColumn(table: string, column: string): Column | undefined {
    const node = this.view?.node;
    return node instanceof SqlDbNode ? node.store?.schema.table(table)?.column(column) : undefined;
  }

  /** Schema edits are actions in both phases: replayed onto every rebuild, scheduled live mid-run. */
  private send(patch: Record<string, unknown>): void {
    if (this.view) this.bus.emit('command', { type: 'action', action: { type: 'reconfigure', nodeId: this.view.id, patch } });
  }
}
