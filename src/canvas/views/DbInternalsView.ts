import { hops } from '../../engine/data/QueryCost';
import type { Table } from '../../engine/data/Schema';
import type { SqlDbNode } from '../../engine/nodes/SqlDbNode';
import { type Palette, withAlpha } from '../Palette';

/**
 * Inside a SQL database (blueprint, World 2): each table is a stack of rows drawn to scale, thin
 * or fat; the last query's seek beam either sweeps a whole stack or hops straight to a row; a
 * write slides a new row in; corrupt rows glitch purple; a table lock is a padlock over everything
 * and a background delete is a fuse burning down.
 */

const [LEFT, RIGHT, GAP, MIN_STACK] = [84, 12, 14, 18];
/** Pixels of stack per decade of rows: a million rows is a tall stack, a hundred a short one. */
const PX_PER_DECADE = 11;
/** A sweep takes this long to cross a stack, however tall; a hop lands in a third of it. */
const SWEEP_MS = 700;

const mono = '10px "IBM Plex Mono", ui-monospace, monospace';
const fmt = (n: number): string => Math.round(n).toLocaleString('en-US');
/** Stack height in px for a table: log scale, so growth is visible without dwarfing everything. */
const stackHeight = (table: Table): number => MIN_STACK + PX_PER_DECADE * Math.log10(Math.max(1, table.rows));
/** Row thickness in px: thin rows are hairlines, a 100 KB row is a slab. */
const rowThickness = (table: Table): number => 1.5 + 1.6 * Math.log10(Math.max(1, table.rowBytes / 100));

/** Height the view needs for this node, so the host can size its canvas. */
export function internalsHeight(node: SqlDbNode): number {
  const tables = [...(node.store?.schema.tables.values() ?? [])];
  return tables.reduce((sum, table) => sum + stackHeight(table) + GAP + 14, 10) + (tables.length === 0 ? 24 : 0);
}

/** `nowMs` is wall-clock time, for the animations; `simMs` is the simulation's, for the lock's countdown. */
export function drawDbInternals(ctx: CanvasRenderingContext2D, node: SqlDbNode, width: number, nowMs: number, simMs: number, palette: Palette): void {
  const store = node.store;
  ctx.font = mono;
  ctx.textBaseline = 'middle';
  if (!store) {
    ctx.fillStyle = palette.inkDim;
    ctx.textAlign = 'left';
    ctx.fillText('no schema', 8, 16);
    return;
  }
  const tops = new Map<string, { top: number; height: number }>();
  let y = 10;
  for (const table of store.schema.tables.values()) {
    const height = stackHeight(table);
    tops.set(table.name, { top: y, height });
    drawStack(ctx, table, y, height, width, nowMs, palette);
    y += height + GAP + 14;
  }
  if (store.lastPlan) drawBeams(ctx, node, tops, width, nowMs, palette);
  if (store.backlog > 0) drawStrip(ctx, `background delete  ·  ${fmt(store.backlog)} rows to go`, y - 10, Math.min(width - 16, Math.log10(Math.max(1, store.backlog)) * 40), false, palette);
  if (store.migration.copying) drawStrip(ctx, `shadow table copy  ·  ${store.migration.remainingS(simMs).toFixed(0)} s to cutover  ·  writes x3`, y - 10, width - 16, true, palette);
  if (node.locked) drawPadlock(ctx, width, y, (store.lockUntilMs - simMs) / 1000, palette);
}

function drawStack(ctx: CanvasRenderingContext2D, table: Table, top: number, height: number, width: number, nowMs: number, palette: Palette): void {
  const [left, right] = [LEFT, width - RIGHT];
  const thickness = rowThickness(table);
  ctx.textAlign = 'right';
  ctx.fillStyle = palette.ink;
  ctx.fillText(table.name, LEFT - 8, top + 6);
  ctx.fillStyle = palette.inkDim;
  ctx.fillText(`${fmt(table.rows)} rows`, LEFT - 8, top + 18);
  // The rows: one line per `thickness` px, so fat rows are fewer, thicker lines.
  ctx.lineWidth = Math.max(1, thickness - 0.6);
  const corruptShare = table.rows > 0 ? table.corrupt / table.rows : 0;
  let n = 0;
  for (let ry = top + thickness / 2; ry < top + height; ry += thickness + 0.6, n++) {
    const corrupt = corruptShare > 0 && (n * 7919) % 97 < corruptShare * 97;
    const jitter = corrupt ? Math.sin(nowMs / 60 + n) * 1.5 : 0;
    ctx.strokeStyle = corrupt ? withAlpha(palette.bot, 0.9) : withAlpha(palette.inkDim, 0.35);
    ctx.beginPath();
    ctx.moveTo(left + jitter, ry);
    ctx.lineTo(right + jitter, ry);
    ctx.stroke();
  }
  // Column chips under the stack: a key, an index, a reference, a rule.
  ctx.textAlign = 'left';
  let x = left;
  for (const column of table.columns) {
    const marks = [column.pk ? 'pk' : column.indexed || column.unique ? 'idx' : '', column.ref ? `>${column.ref}` : '', column.notNull || column.check || column.fk || column.default ? '!' : ''].filter(Boolean);
    const label = [column.name, ...marks].join(' ');
    const w = ctx.measureText(label).width + 8;
    if (x + w > right) break;
    ctx.fillStyle = column.pk ? withAlpha(palette.write, 0.18) : column.indexed || column.unique ? withAlpha(palette.read, 0.16) : withAlpha(palette.inkDim, 0.12);
    ctx.fillRect(x, top + height + 3, w, 11);
    ctx.fillStyle = column.pk ? palette.write : column.indexed || column.unique ? palette.read : palette.inkDim;
    ctx.fillText(label, x + 4, top + height + 9);
    x += w + 4;
  }
}

/** The last plan's seek beams: one per table it read, fanning out from the left. A sweep crosses the stack; a hop lands in three steps. */
function drawBeams(ctx: CanvasRenderingContext2D, node: SqlDbNode, tops: Map<string, { top: number; height: number }>, width: number, nowMs: number, palette: Palette): void {
  const store = node.store;
  if (!store?.lastPlan) return;
  const phase = (nowMs % SWEEP_MS) / SWEEP_MS;
  const [left, right] = [LEFT, width - RIGHT];
  for (const touch of store.lastPlan) {
    const at = tops.get(touch.table);
    const table = store.schema.table(touch.table);
    if (!at || !table) continue;
    const hop = hops(store.schema, touch);
    if (touch.insert || touch.update) {
      // A write: a new row slides in at the bottom of the stack.
      const slide = Math.min(1, phase * 1.6);
      [ctx.strokeStyle, ctx.lineWidth] = [withAlpha(palette.write, 0.9), rowThickness(table)];
      ctx.beginPath();
      ctx.moveTo(right - (right - left) * slide, at.top + at.height - 2);
      ctx.lineTo(right, at.top + at.height - 2);
      ctx.stroke();
    } else if (touch.delete) {
      [ctx.strokeStyle, ctx.lineWidth] = [withAlpha(palette.error, 0.8), 1];
      ctx.strokeRect(left - 2, at.top + at.height * 0.4, right - left + 4, 3);
    } else if (hop) {
      // Three steps down the tree, then the row lights up.
      const target = at.top + at.height * 0.62;
      ctx.strokeStyle = withAlpha(palette.read, 0.9);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(left - 4, at.top + 3);
      const steps = 3;
      const shown = Math.min(steps, Math.floor(phase * 3 * (steps + 1)));
      for (let i = 1; i <= shown; i++) ctx.lineTo(left + ((right - left) * i) / (steps + 1), at.top + 3 + ((target - at.top - 3) * i) / steps);
      ctx.stroke();
      if (shown >= steps) {
        ctx.strokeStyle = withAlpha(palette.hit, 0.95);
        ctx.lineWidth = Math.max(1.5, rowThickness(table));
        ctx.beginPath();
        ctx.moveTo(left, target);
        ctx.lineTo(right, target);
        ctx.stroke();
      }
    } else {
      // A sweep: the beam crosses every row, top to bottom, trailing what it has already read.
      const beam = at.top + at.height * phase;
      const trail = ctx.createLinearGradient(0, at.top, 0, beam);
      trail.addColorStop(0, withAlpha(palette.read, 0));
      trail.addColorStop(1, withAlpha(palette.read, 0.25));
      ctx.fillStyle = trail;
      ctx.fillRect(left, at.top, right - left, beam - at.top);
      ctx.strokeStyle = withAlpha(palette.read, 1);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(left - 4, beam);
      ctx.lineTo(right, beam);
      ctx.stroke();
    }
  }
}

/** A banner under the stacks: a background delete's fuse (solid, shrinking with the rows) or an online copy (dashed, full width). */
function drawStrip(ctx: CanvasRenderingContext2D, text: string, y: number, barWidth: number, dashed: boolean, palette: Palette): void {
  [ctx.textAlign, ctx.fillStyle] = ['left', palette.write];
  ctx.fillText(text, 8, y);
  [ctx.strokeStyle, ctx.lineWidth] = [withAlpha(palette.write, 0.7), 3];
  ctx.setLineDash(dashed ? [4, 3] : []);
  ctx.beginPath();
  ctx.moveTo(8, y + 9);
  ctx.lineTo(8 + barWidth, y + 9);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawPadlock(ctx: CanvasRenderingContext2D, width: number, height: number, secondsLeft: number, palette: Palette): void {
  ctx.fillStyle = withAlpha(palette.bg, 0.55);
  ctx.fillRect(0, 0, width, height);
  const [cx, cy] = [width / 2, Math.min(height / 2, 70)]; // near the top, where the drawer shows it unscrolled
  [ctx.strokeStyle, ctx.fillStyle, ctx.lineWidth] = [palette.error, withAlpha(palette.error, 0.25), 3];
  ctx.beginPath();
  ctx.roundRect(cx - 18, cy - 4, 36, 28, 4);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy - 6, 11, Math.PI, 0);
  ctx.stroke();
  [ctx.textAlign, ctx.fillStyle] = ['center', palette.error];
  ctx.fillText(`table lock  ·  ${Math.max(0, secondsLeft).toFixed(1)} s`, cx, cy + 38);
}
