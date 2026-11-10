import type { ClientNode } from '../nodes/ClientNode';
import type { NodeBase } from '../nodes/NodeBase';
import { type Request, Status } from './Request';
import type { Topology } from './Topology';

/**
 * Moves particles between nodes. A request travels forward one wire at a time; when the last
 * node on its path has served it, the response retraces the same wires back to where it began.
 * A source may then send it on again (a resolved name, a redirect to follow).
 */

/** One particle on one wire, departing at departMs and arriving at atMs. The canvas draws these; `dns` and `redirect` fix its look at departure. */
export interface Transit { request: Request; from: string; to: string; departMs: number; atMs: number; response: boolean; dns?: boolean; redirect?: boolean }

/**
 * A node that chooses the next hop itself (route tables, routers, balancers); others use their first wire. `answers`:
 * with no next hop it answers the request itself (a server) rather than failing it with a 503 (a forwarder).
 * `reroute`: another target for a request whose first choice refused the connection, if this node can fail over.
 */
export interface Routing {
  readonly answers: boolean;
  route(request: Request, targets: readonly string[]): string | undefined;
  reroute?(request: Request, refused: string, targets: readonly string[]): string | undefined;
}
/** A node that sends a request on again when its answer comes back to it (a recursive resolver), or passes it back with undefined. */
export interface Recursor { resume(request: Request, from: string, atMs: number): string | undefined }
/** A node that sends requests of its own (health probes) and wants the answers. */
export interface Originator { receive(request: Request, atMs: number): void }
/** A node that needs to know what it is wired to. Told on every topology change. */
export interface Wired { rewire(targets: readonly { id: string; type: string }[]): void }
/** `terminal`: a request reached its final status in the router's hands (where, and the node it came from). `sent`: every particle put on a wire. `accepted`: a node took a request in from `from`; taps read these. */
export interface RouterHooks {
  terminal(request: Request, at: string, from?: string): void;
  sent?(transit: Transit): void;
  accepted?(request: Request, at: string, from: string, atMs: number): void;
}
const isRouting = (node: object): node is Routing => 'route' in node;
const isRecursor = (node: object): node is Recursor => 'resume' in node;
const isOriginator = (node: object): node is Originator => 'receive' in node;

const byArrival = (a: Transit, b: Transit): number => a.atMs - b.atMs || a.request.id - b.request.id;

export class HopRouter {
  /** Standby for a node: when the primary is dead, its traffic is delivered here instead. */
  readonly failover = new Map<string, string>();
  /** Forward particles in flight, by destination node. */
  private readonly inbound = new Map<string, Transit[]>();
  private responses: Transit[] = [];
  /** The nodes each request has left, in order: the way back. */
  private readonly trails = new WeakMap<Request, string[]>();

  constructor(private readonly topology: Topology, private readonly hooks: RouterHooks) {}
  /** Everything currently on a wire. */
  get transits(): Transit[] { return [...[...this.inbound.values()].flat(), ...this.responses]; }

  /** Sends a request out of `from` at `departMs`: a source emitting it, or a node that has just served it. */
  send(from: string, request: Request, departMs: number): void {
    const node: NodeBase | ClientNode | undefined = this.topology.nodes.get(from) ?? this.topology.clients.get(from);
    const targets = this.topology.outgoing(from);
    const to = node && isRouting(node) ? node.route(request, targets) : targets[0];
    if (to !== undefined) this.sendTo(from, to, request, departMs);
    else if (node && (!isRouting(node) || node.answers)) this.respond(request, from, departMs); // the end of the line: it answers
    else if (request.complete(Status.Unavailable, departMs)) this.hooks.terminal(request, from); // nowhere to send it
  }

  /** Puts a request on the wire from `from` straight to `to`. */
  sendTo(from: string, to: string, request: Request, departMs: number): void {
    const trail = this.trails.get(request) ?? [];
    trail.push(from);
    this.trails.set(request, trail);
    const bytes = request.lookup ? 0 : request.bytes; // a lookup carries the name, not the payload
    const transit: Transit = { request, from, to, departMs, atMs: this.topology.transit(from, to, bytes, departMs), response: false, dns: request.lookup };
    this.enqueue(transit);
    this.hooks.sent?.(transit);
  }

  /** Hands a node every particle that reaches it before `endMs`, in arrival order. Call just before the node steps. */
  deliver(node: NodeBase, endMs: number): void {
    const waiting = this.inbound.get(node.id);
    if (!waiting?.length) return;
    const due = waiting.filter((transit) => transit.atMs < endMs).sort(byArrival);
    if (due.length === 0) return;
    this.inbound.set(node.id, waiting.filter((transit) => transit.atMs >= endMs));

    const standby = this.topology.nodes.get(this.failover.get(node.id) ?? '');
    const target = !node.alive && standby?.alive ? standby : node;
    for (const { request, atMs, from } of due) {
      if (request.terminal) continue; // its client gave up while it was on the wire
      if (!target.alive && target.silent) continue; // a black hole: nothing comes back, and the client times out
      // A cached record pointing at an address the server has moved away from: nothing answers there any more.
      const moved = request.address !== undefined && request.address.startsWith(target.id) && !this.topology.answersAt(target.id, request.address);
      if (!moved && target.accept(request, atMs)) {
        if (request.terminal) this.hooks.terminal(request, node.id, from); // answered at the door (404, 401)
        else this.hooks.accepted?.(request, node.id, from, atMs);
        continue;
      }
      // Connection refused by a dead node: a balancer upstream may pick another server at once.
      const upstream = this.topology.nodes.get(from);
      const other = !target.alive && upstream && isRouting(upstream) ? upstream.reroute?.(request, node.id, this.topology.outgoing(from)) : undefined;
      if (other !== undefined) this.enqueue({ request, from, to: other, departMs: atMs, atMs, response: false });
      else if (request.complete(Status.Unavailable, atMs)) this.hooks.terminal(request, node.id, from); // dead, full or gone: 503 at its edge
    }
  }

  /** Moves every response that lands before `endMs`, hop by hop, until it reaches its origin or runs past the tick. */
  returnResponses(endMs: number): void {
    for (;;) {
      const due = this.responses.filter((transit) => transit.atMs < endMs).sort(byArrival);
      if (due.length === 0) return;
      this.responses = this.responses.filter((transit) => transit.atMs >= endMs);
      for (const { request, to, from, atMs } of due) {
        const node = this.topology.nodes.get(to);
        const client = this.topology.clients.get(to);
        if (node) {
          // A resolver sends it up the chain again; anything else passes it back, or keeps it if it sent it (a probe).
          const next = isRecursor(node) ? node.resume(request, from, atMs) : undefined;
          if (next !== undefined) this.sendTo(to, next, request, atMs);
          else if (this.trails.get(request)?.length) this.respond(request, to, atMs);
          else if (isOriginator(node)) node.receive(request, atMs);
        } else if (client && !request.terminal) {
          // Back at its source. An answer that arrives after the deadline is still a timeout.
          if (request.expire(atMs)) this.hooks.terminal(request, to, from);
          else {
            // The source may send it on (a resolved name, a redirect), fail it itself (an address nothing is wired to), or take the answer.
            const next = client.resume(request, atMs);
            if (request.terminal) this.hooks.terminal(request, to, from);
            else if (next !== undefined) this.sendTo(to, next, request, atMs);
            else if (request.complete(Status.Ok, atMs)) this.hooks.terminal(request, to, from);
          }
        }
      }
    }
  }

  /** Starts, or continues, a response at node `at`: one wire back along the trail. */
  private respond(request: Request, at: string, departMs: number): void {
    const to = this.trails.get(request)?.pop();
    if (to === undefined) return;
    const atMs = this.topology.transit(at, to, request.responseBytes, departMs);
    const transit: Transit = { request, from: at, to, departMs, atMs, response: true, dns: request.lookup, redirect: request.redirect !== undefined };
    this.responses.push(transit);
    this.hooks.sent?.(transit);
  }

  private enqueue(transit: Transit): void {
    const wire = this.inbound.get(transit.to) ?? [];
    wire.push(transit);
    this.inbound.set(transit.to, wire);
  }
}
