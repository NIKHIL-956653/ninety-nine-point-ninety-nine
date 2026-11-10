import type { BoardSpec, LinkSpec, NodeSpec } from '../../levels/schema/LevelSpec';
import type { WaveSpec } from '../../levels/schema/WaveSpec';
import type { EventSink } from '../metrics/LogEvents';
import { ClientNode } from '../nodes/ClientNode';
import type { NodeBase } from '../nodes/NodeBase';
import { Shared, createNode } from '../nodes/NodeFactory';
import type { Wired } from './HopRouter';
import { Link } from './Link';

export { LOCAL_LINK_MS, Link } from './Link';

/** The board as a graph: traffic sources, queueing nodes, the wires between them, and which wires are legal. */

export type LinkCheck = { ok: true } | { ok: false; reason: string };
const refuse = (reason: string): LinkCheck => ({ ok: false, reason });

/** Node types that only answer: nothing can be wired out of them. */
export const SINKS: ReadonlySet<string> = new Set(['sql-db', 'gpu-worker']);
const isWired = (node: object): node is Wired => 'rewire' in node;

export class Topology {
  readonly clients = new Map<string, ClientNode>();
  readonly nodes = new Map<string, NodeBase>();
  /** Where each card sits, and the name on it. */
  readonly positions = new Map<string, { x: number; y: number; label: string | undefined }>();
  readonly links: Link[] = [];
  /** Bumped on every change: the canvas redraws wires, and cached lookups rebuild. */
  version = 0;
  private readonly shared = new Shared();
  private cachedAt = -1;
  private cachedOrder: string[] = [];
  private readonly cachedOut = new Map<string, string[]>();

  constructor(private readonly wave: WaveSpec, private readonly sink?: EventSink) {}

  static fromBoard(board: BoardSpec, wave: WaveSpec, sink?: EventSink): Topology {
    const topology = new Topology(wave, sink);
    for (const node of board.nodes) topology.addNode(node);
    for (const link of board.links) topology.connect(link);
    return topology;
  }

  has(id: string): boolean {
    return this.clients.has(id) || this.nodes.has(id);
  }

  addNode(spec: NodeSpec): void {
    if (this.has(spec.id)) throw new Error(`Topology: duplicate node id "${spec.id}"`);
    if (spec.type === 'client') this.clients.set(spec.id, new ClientNode({ ...spec.config, id: spec.id }, this.wave, this.shared, () => this.outgoing(spec.id)));
    else this.nodes.set(spec.id, createNode(spec, this.sink, this.shared));
    this.shared.addresses.set(spec.id, spec.id);
    this.shared.types.set(spec.id, spec.type);
    this.positions.set(spec.id, { x: spec.x, y: spec.y, label: spec.label });
    this.version++;
  }

  /** Removes a node and every wire attached to it. */
  removeNode(id: string): void {
    if (!this.clients.delete(id) && !this.nodes.delete(id)) return;
    this.positions.delete(id);
    this.shared.addresses.delete(id);
    this.shared.types.delete(id);
    for (let i = this.links.length - 1; i >= 0; i--) {
      const link = this.links[i];
      if (link && (link.from === id || link.to === id)) this.links.splice(i, 1);
    }
    this.version++;
  }

  /** Port rules. The canvas calls this while a wire is being dragged: green when ok, a red bounce with the reason when not. */
  canConnect(from: string, to: string): LinkCheck {
    if (!this.has(from) || !this.has(to)) return refuse('Both ends must be on the board.');
    if (from === to) return refuse('A node cannot be wired to itself.');
    if (this.clients.has(to)) return refuse('Traffic sources only send; responses return along the same wire.');
    if (SINKS.has(this.nodes.get(from)?.type ?? '')) return refuse('This node only answers; it has no output port.');
    if (this.link(from, to)) return refuse('These two are already wired.');
    if (this.reaches(to, from)) return refuse('That wire would send traffic in a loop.');
    return { ok: true };
  }

  connect(spec: LinkSpec): void {
    const check = this.canConnect(spec.from, spec.to);
    if (!check.ok) throw new Error(`Topology: cannot wire ${spec.from} -> ${spec.to}. ${check.reason}`);
    this.links.push(new Link(spec));
    this.version++;
  }

  disconnect(from: string, to: string): void {
    const index = this.links.findIndex((link) => link.from === from && link.to === to);
    if (index < 0) return;
    this.links.splice(index, 1);
    this.version++;
  }

  link(from: string, to: string): Link | undefined {
    return this.links.find((link) => link.from === from && link.to === to);
  }

  /** Ids this node is wired out to, in the order the wires were drawn. Taps are not wires. */
  outgoing(id: string): readonly string[] {
    this.refresh();
    return this.cachedOut.get(id) ?? [];
  }

  /** The sinks tapping node `id`. */
  taps(id: string): string[] {
    return this.links.filter((link) => link.tap && link.from === id).map((link) => link.to);
  }

  /** Puts `bytes` on the wire between two nodes at `departMs` and returns when they arrive. Responses travel the wire the other way. */
  transit(from: string, to: string, bytes: number, departMs: number): number {
    const link = this.links.find((candidate) => !candidate.tap && candidate.joins(from, to));
    if (!link) throw new Error(`Topology: no wire between ${from} and ${to}`);
    return link.transit(link.from === from, bytes, departMs);
  }

  /** Addresses (blueprint 1.1): every node answers at its own address until a migration moves it. */
  addressOf(id: string): string | undefined {
    return this.shared.addresses.get(id);
  }
  /** Moves a node to a new address. It keeps answering at the old one until `retire` is called. */
  setAddress(id: string, address: string): void {
    const old = this.shared.addresses.get(id);
    if (old === undefined) return;
    this.shared.addresses.set(id, address);
    this.shared.aliases.set(id, old);
  }
  retire(id: string): void {
    this.shared.aliases.delete(id);
  }
  /** Whether a request sent to `address` finds node `id` there. */
  answersAt(id: string, address: string): boolean {
    return this.shared.addresses.get(id) === address || this.shared.aliases.get(id) === address;
  }
  /** The node at an address, or undefined for an address nothing answers at any more. */
  byAddress(address: string): string | undefined {
    for (const [id, at] of this.shared.addresses) if (at === address) return id;
    return undefined;
  }

  /** Once per tick: wire utilization. */
  endTick(): void {
    for (const link of this.links) link.endTick();
  }

  /** Queueing nodes, upstream first. Stepping them in this order lets a request cross several hops inside one tick. */
  get order(): readonly string[] {
    this.refresh();
    return this.cachedOrder;
  }

  private reaches(from: string, target: string, seen = new Set<string>()): boolean {
    if (from === target) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return this.links.some((link) => link.from === from && this.reaches(link.to, target, seen));
  }

  /** After any change: rebuilds the outgoing lists and the topological order (Kahn's algorithm), and tells each node what it is wired to. */
  private refresh(): void {
    if (this.cachedAt === this.version) return;
    this.cachedAt = this.version;
    this.cachedOut.clear();
    const waitingOn = new Map<string, number>([...this.nodes.keys()].map((id) => [id, 0]));
    for (const link of this.links) {
      if (link.tap) continue;
      this.cachedOut.set(link.from, [...(this.cachedOut.get(link.from) ?? []), link.to]);
      if (this.nodes.has(link.from)) waitingOn.set(link.to, (waitingOn.get(link.to) ?? 0) + 1);
    }
    const ready = [...waitingOn].filter(([, count]) => count === 0).map(([id]) => id);
    this.cachedOrder = [];
    for (let id = ready.shift(); id !== undefined; id = ready.shift()) {
      this.cachedOrder.push(id);
      for (const next of this.cachedOut.get(id) ?? []) {
        const left = (waitingOn.get(next) ?? 0) - 1;
        waitingOn.set(next, left);
        if (left === 0) ready.push(next);
      }
    }
    for (const [id, node] of this.nodes) {
      if (isWired(node)) node.rewire((this.cachedOut.get(id) ?? []).map((to) => ({ id: to, type: this.nodes.get(to)?.type ?? 'client' })));
    }
  }
}
