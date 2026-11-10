import type { MixEntry } from '../../levels/schema/WaveSpec';
import type { Work } from '../queue/WorkQueue';
import { Status } from './Status';

export { Status, type StatusClass, isFailure, statusClass } from './Status';

/** A request bundle (blueprint 2.1): one visible particle carrying `weight` requests. Times are sim ms and may fall between ticks. */
export type RequestKind = 'read' | 'write' | 'message' | 'dns' | 'probe' | 'bot' | 'leak';

export const DEFAULT_TIMEOUT_MS = 3000;
/** One request in this many records a span per hop (blueprint 2.8), chosen by id so replays match. */
export const TRACE_EVERY = 200;

export interface Hop { readonly nodeId: string; readonly enterMs: number; readonly queueWaitMs: number; readonly serviceMs: number; readonly exitMs: number }
/** What a name lookup came back with. */
export interface DnsAnswer { address: string; ttlMs: number }

export interface RequestSpec {
  id: number;
  kind: RequestKind;
  weight: number;
  bornMs: number;
  timeoutMs?: number;
  priority?: number;
  key?: number | undefined; // rank of the data key it addresses, when it addresses one
  user?: number | undefined; // which of the source's users sent it: browser caches and sessions are per user
  mix?: MixEntry | undefined; // the slice of the traffic mix it came from: endpoint, payload, CPU cost
}

export class Request implements Work {
  readonly id: number;
  readonly kind: RequestKind;
  weight: number; // request units; shrinks when part of the bundle fails and is forked off
  readonly bornMs: number;
  readonly timeoutMs: number;
  readonly priority: number;
  readonly key: number | undefined;
  readonly user: number;
  mix: MixEntry | undefined; // the source may swap it before sending (PUT rewritten as PATCH)
  readonly traced: boolean;
  zombie = false; // its client already got a 504, but a copy still sits in a server queue
  status: Status | undefined; // terminal status; undefined while in flight
  doneMs: number | undefined;
  nodeId: string | undefined; // the node currently holding it, and when it got there
  hopEnterMs = 0;
  eager = false; // found a free worker on arrival: service started at once, however late the tick delivered it
  readonly hops: Hop[] = [];
  // The front door (World 1): what happens to it before and after the server.
  lookup = false; // resolving its host name: a white diamond on the DNS wires
  dnsStage = 0; // how far up the chain the resolver has taken it
  dns: DnsAnswer | undefined; // the record it resolved, once it has one
  address: string | undefined; // the address it was sent to; a server that has moved refuses it
  responseBytes = 0; // payload of the answer, set by the server: drives the response particle's size and wire time
  redirect: { to: string; permanent: boolean } | undefined; // a 3xx answer the client must follow
  urlSecret = false; // carries credentials in its URL: every log on the way copies them
  bodySecret = false; // carries credentials in its body: safe from logs, not from a sniffer on a plain wire
  detailedError = false; // a 500 whose body names a server: a scanner reads it
  via: { balancer: string; server: string } | undefined; // the balancer that placed it, and where

  constructor(spec: RequestSpec) {
    this.id = spec.id;
    this.kind = spec.kind;
    this.weight = spec.weight;
    this.bornMs = spec.bornMs;
    this.timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.priority = spec.priority ?? 0;
    this.key = spec.key;
    this.user = spec.user ?? 0;
    this.mix = spec.mix;
    this.traced = spec.id % TRACE_EVERY === 0;
  }

  get terminal(): boolean { return this.status !== undefined; }
  /** Method + path label, e.g. "GET /users/{id}". */
  get endpoint(): string | undefined { return this.mix?.endpoint; }
  /** Host name it is addressed to, when the level has DNS. */
  get host(): string | undefined { return this.mix?.host; }
  /** Payload size: drives wire transit time and particle radius. */
  get bytes(): number { return this.mix?.bytes ?? 0; }
  /** End-to-end sojourn time, once terminal. */
  get latencyMs(): number | undefined { return this.doneMs === undefined ? undefined : this.doneMs - this.bornMs; }

  enter(nodeId: string, atMs: number): void {
    this.nodeId = nodeId;
    this.hopEnterMs = atMs;
  }

  /** Leaves the current node. `startMs` is when its own service began. Traced requests keep the span. */
  leave(startMs: number, exitMs: number): void {
    if (this.traced && this.nodeId !== undefined) {
      const enterMs = this.hopEnterMs;
      this.hops.push({ nodeId: this.nodeId, enterMs, queueWaitMs: startMs - enterMs, serviceMs: exitMs - startMs, exitMs });
    }
    this.nodeId = undefined;
  }

  /** Sets the terminal status. Returns false, changing nothing, if it already had one. */
  complete(status: Status, atMs: number): boolean {
    if (this.terminal) return false;
    this.status = status;
    this.doneMs = atMs;
    return true;
  }

  /** Client timeout: 504 at exactly bornMs + timeoutMs. A copy still queued at a node becomes a zombie. */
  expire(nowMs: number): boolean {
    if (this.terminal || nowMs - this.bornMs <= this.timeoutMs) return false;
    this.zombie = this.nodeId !== undefined;
    return this.complete(Status.Timeout, this.bornMs + this.timeoutMs);
  }

  /** Splits `weight` units off into an in-flight twin (same id and trace) so part of a bundle can fail on its own. */
  fork(weight: number): Request {
    const twin = new Request({ ...this, weight }); // an instance carries every field of its own spec
    twin.hops.push(...this.hops);
    this.weight -= weight;
    return twin;
  }
}
