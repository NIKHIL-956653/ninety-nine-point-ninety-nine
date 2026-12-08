import type { ChaosEntry, ChaosType } from '../../levels/schema/LevelSpec';
import type { Request } from '../core/Request';
import { TICK_MS, secondsToTicks } from '../core/Tick';
import type { Topology } from '../core/Topology';
import type { ClientNode } from '../nodes/ClientNode';
import { SinkNode } from '../nodes/ExternalNodes';
import { SqlDbNode } from '../nodes/SqlDbNode';

/**
 * One handler per chaos event type (blueprint 2.7). Each mutates engine state through the same
 * node API the player's actions use: nothing in chaos is special-cased in the physics.
 */

export interface ChaosContext {
  topology: Topology;
  /** A request the event itself ended (the queue of a crashed node): where it was. */
  ended(request: Request, at: string): void;
  /** Runs `undo` at `tick`: how a window ends. */
  at(tick: number, undo: () => void): void;
}

type Handler<T extends ChaosType> = (entry: Extract<ChaosEntry, { type: T }>, tick: number, untilTick: number, context: ChaosContext) => void;

/** The traffic sources an entry is aimed at: one by id, or all of them. */
const sources = (target: string | undefined, { topology }: ChaosContext): ClientNode[] => {
  if (target === undefined) return [...topology.clients.values()];
  const client = topology.clients.get(target);
  return client ? [client] : [];
};

const HANDLERS: { [T in ChaosType]: Handler<T> } = {
  // The wave itself is multiplied; what breaks, if anything, is the player's own topology.
  trafficSpike(entry, tick, untilTick, context) {
    for (const client of sources(entry.target, context)) client.multiply(tick, untilTick, entry.multiplier);
  },

  mixShift(entry, tick, untilTick, context) {
    for (const client of sources(entry.target, context)) client.multiply(tick, untilTick, entry.multiplier ?? 1, entry.mix);
  },

  keySurge(entry, tick, untilTick, context) {
    for (const client of sources(entry.target, context)) client.surgeKeys(tick, untilTick, entry.firstKey, entry.lastKey, entry.multiplier);
  },

  // Dead for the whole window: its queue is lost as 503s and it boots empty when the window ends.
  nodeCrash(entry, tick, _untilTick, context) {
    const ofType = [...context.topology.nodes.values()].filter((node) => node.type === entry.ofType);
    const node = entry.target === undefined ? ofType[(entry.nth ?? 0) % Math.max(1, ofType.length)] : context.topology.nodes.get(entry.target);
    for (const request of node?.crash(tick, 'NODE_DOWN', entry.durationS * 1000, entry.silent ?? false) ?? []) context.ended(request, node?.id ?? '');
  },

  latencyInject(entry, _tick, untilTick, context) {
    const links = entry.links.map(({ from, to }) => context.topology.link(from, to)).filter((link) => link !== undefined);
    for (const link of links) link.latencyMs += entry.addMs;
    context.at(untilTick, () => links.forEach((link) => (link.latencyMs -= entry.addMs)));
  },

  errorInject(entry, _tick, untilTick, context) {
    const node = context.topology.nodes.get(entry.target);
    if (!node) return;
    const before = node.errorRate;
    node.errorRate = entry.errorRate;
    context.at(untilTick, () => (node.errorRate = before));
  },

  snifferTap(entry, _tick, untilTick, context) {
    const sink = context.topology.nodes.get(entry.target);
    if (!(sink instanceof SinkNode)) return;
    sink.active = true;
    context.at(untilTick, () => (sink.active = false));
  },

  // The zone learns the new address at once; the old one still answers for the window (the grace period), then goes dark.
  // Every cache keeps the old address until its TTL runs out, however long that is.
  dnsIpChange(entry, _tick, untilTick, context) {
    const current = context.topology.addressOf(entry.target);
    if (current === undefined) return;
    const generation = Number(current.split('#')[1] ?? 1) + 1;
    context.topology.setAddress(entry.target, `${entry.target}#${generation}`);
    context.at(untilTick, () => context.topology.retire(entry.target));
  },

  tableGrowth(entry, tick, untilTick, context) {
    const db = context.topology.nodes.get(entry.target);
    if (db instanceof SqlDbNode) db.store?.grow(entry.table, entry.rows, tick, untilTick);
  },

  schemaChange(entry, tick, untilTick, context) {
    const db = context.topology.nodes.get(entry.target);
    if (db instanceof SqlDbNode) db.store?.alter(entry.table, entry.column, (untilTick - tick) * TICK_MS / 1000, tick * TICK_MS, tick);
  },

  // One delete, as a request would do it: refused, cascaded under a lock, or handed to the background job.
  bigDelete(entry, tick, _untilTick, context) {
    const db = context.topology.nodes.get(entry.target);
    if (db instanceof SqlDbNode) db.store?.deleteRow(entry.table, entry.children, tick * TICK_MS, tick);
  },
};

/** Applies one script entry at `tick`. */
export function fireChaos(entry: ChaosEntry, tick: number, context: ChaosContext): void {
  const handler = HANDLERS[entry.type] as Handler<ChaosType>;
  handler(entry, tick, tick + secondsToTicks(entry.durationS), context);
}
