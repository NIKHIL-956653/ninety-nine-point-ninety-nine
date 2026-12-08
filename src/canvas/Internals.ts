import { DnsAuthoritativeNode, DnsResolverNode } from '../engine/nodes/DnsNodes';
import { SinkNode } from '../engine/nodes/ExternalNodes';
import { LoadBalancerNode, StaticRouterNode } from '../engine/nodes/LoadBalancerNode';
import type { NodeBase } from '../engine/nodes/NodeBase';
import { SqlDbNode } from '../engine/nodes/SqlDbNode';
import { hops } from '../engine/data/QueryCost';
import { type Palette, withAlpha } from './Palette';

/**
 * What a node shows of its own workings, drawn on its card (blueprint 3.4, "type-specific internals").
 * So far: the Load Balancer's pool lights and the Static Router's key split. Caches, replicas,
 * shards and queues add theirs here as they arrive.
 */

/** A caption that reads the node's own settings: a Static Router is named by its split. Undefined for nodes with nothing to say. */
export function internalName(node: NodeBase | undefined): string | undefined {
  if (!(node instanceof StaticRouterNode) || node.ranges.length === 0) return undefined;
  const keys = node.ranges[node.ranges.length - 1]?.upTo ?? 0;
  const name = (key: number): string => (keys === 26 ? String.fromCharCode(64 + key) : String(key));
  return node.ranges.map((range, i) => `${name((node.ranges[i - 1]?.upTo ?? 0) + 1)}–${name(range.upTo)}`).join(' | ');
}

/** Draws the internals of `node` on the card centred at (x, y). */
export function drawInternals(ctx: CanvasRenderingContext2D, node: NodeBase, x: number, y: number, palette: Palette): void {
  if (node instanceof LoadBalancerNode) poolLights(ctx, node, x, y, palette);
  else if (node instanceof StaticRouterNode) keySplit(ctx, node, x, y, palette);
  else if (node instanceof SinkNode) pile(ctx, node, x, y, palette);
  else if (node instanceof DnsResolverNode) caption(ctx, node.cache ? `cache ${hitShare(node)}` : 'no cache', x, y, node.cache ? palette.hit : palette.inkDim);
  else if (node instanceof DnsAuthoritativeNode) caption(ctx, `TTL ${node.ttlS}s`, x, y, palette.dns);
  else if (node instanceof SqlDbNode && node.store) schemaLine(ctx, node, x, y, palette);
}

/** A database with a schema: its rows, and whether the last query hopped or swept. A padlock while a table lock holds. */
function schemaLine(ctx: CanvasRenderingContext2D, db: SqlDbNode, x: number, y: number, palette: Palette): void {
  const store = db.store;
  if (!store) return;
  let rows = 0;
  for (const table of store.schema.tables.values()) rows += table.rows;
  const sweeps = store.lastPlan?.some((touch) => hops(store.schema, touch) === false) ?? false;
  const text = db.locked ? 'locked' : store.migration.copying ? 'copying' : `${rows >= 1000 ? `${(rows / 1000).toFixed(rows < 10_000 ? 1 : 0)}k` : Math.round(rows)}${store.lastPlan ? (sweeps ? ' sweep' : ' hop') : ' rows'}`;
  caption(ctx, text, x, y, db.locked ? palette.error : store.migration.copying || sweeps ? palette.write : palette.hit);
}

const hitShare = (resolver: DnsResolverNode): string => `${Math.round((100 * resolver.hits) / Math.max(1, resolver.hits + resolver.misses))}%`;

/** A short status line under the glyph, in the card's numeric type. */
function caption(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, colour: string): void {
  ctx.font = '9px "IBM Plex Mono", ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = colour;
  ctx.fillText(text, x + 44, y + 25);
}

/** What a sink has copied so far: a pile of keys (purple) and a count. Grey while it has nothing. */
function pile(ctx: CanvasRenderingContext2D, sink: SinkNode, x: number, y: number, palette: Palette): void {
  const count = Math.round(sink.collected);
  const stack = Math.min(5, Math.ceil(count / 20));
  for (let i = 0; i < stack; i++) {
    ctx.fillStyle = withAlpha(palette.bot, 0.5 + 0.1 * i);
    ctx.fillRect(x - 14 + i * 2, y + 22 - i * 3, 12, 2.5);
  }
  caption(ctx, count > 0 ? String(count) : sink.active ? 'listening' : 'off', x, y, count > 0 ? palette.bot : palette.inkDim);
}

/** One light per wired server: green in the pool, amber while probes disagree, red once ejected, hollow when nobody is checking. */
function poolLights(ctx: CanvasRenderingContext2D, lb: LoadBalancerNode, x: number, y: number, palette: Palette): void {
  const colours = { healthy: palette.hit, probing: palette.write, ejected: palette.error };
  const step = Math.min(10, 46 / Math.max(1, lb.pool.length));
  lb.pool.forEach((id, i) => {
    ctx.beginPath();
    ctx.arc(x + i * step, y + 27, Math.min(3.2, step / 2 - 0.6), 0, Math.PI * 2);
    if (lb.checker.config.enabled) {
      ctx.fillStyle = colours[lb.checker.state(id)];
      ctx.fill();
    } else {
      ctx.lineWidth = 1;
      ctx.strokeStyle = withAlpha(palette.inkDim, 0.8);
      ctx.stroke();
    }
  });
}

/** The key space as a bar, cut where each range ends: the split is fixed, and visibly not where the traffic is. */
function keySplit(ctx: CanvasRenderingContext2D, router: StaticRouterNode, x: number, y: number, palette: Palette): void {
  const keys = router.ranges[router.ranges.length - 1]?.upTo ?? 0;
  if (keys <= 0) return;
  const [left, width, top] = [x - 2, 44, y + 24];
  let from = 0;
  router.ranges.forEach((range, i) => {
    ctx.fillStyle = withAlpha(i % 2 === 0 ? palette.read : palette.write, 0.75);
    ctx.fillRect(left + (from / keys) * width, top, ((range.upTo - from) / keys) * width - 1, 5);
    from = range.upTo;
  });
}
