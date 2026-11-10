import type { Transit } from '../core/HopRouter';
import { Request } from '../core/Request';
import type { Topology } from '../core/Topology';
import { type EventSink, NodeBase, type NodeConfig } from './NodeBase';

/**
 * Things outside the player's system that see its traffic (World 1): logs that copy every URL,
 * a sniffer on a café Wi-Fi, a scanner reading error bodies. Each hangs off a node by a tap and
 * counts what it manages to copy; what it copies can feed an attacker.
 */

export type SinkKind = 'history' | 'proxy-log' | 'server-log' | 'sniffer' | 'scanner' | 'logging';

/** When a tap gets to look at a request. */
export type Moment = 'spawn' | 'accept' | 'terminal';

export interface SinkConfig extends Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs' | 'errorRate' | 'degradationCurve' | 'monthlyCost'> {
  kind: SinkKind;
  /** The attacker (a Traffic Source) that gets what this sink copies. */
  feeds?: string;
  /** Integrity counter it adds to. Default by kind. */
  counter?: string;
  /** A sniffer starts switched off; a chaos event switches it on for its window. */
  active?: boolean;
}

const COUNTERS: Record<SinkKind, string | undefined> = {
  history: 'leakedCredentials',
  'proxy-log': 'leakedCredentials',
  'server-log': 'leakedCredentials',
  sniffer: 'leakedCredentials',
  scanner: 'leakedHostnames',
  logging: undefined,
};

export class SinkNode extends NodeBase {
  readonly kind: SinkKind;
  readonly feeds: string | undefined;
  readonly counter: string | undefined;
  active: boolean;
  /** Request units copied so far: the pile of keys on the card. */
  collected = 0;

  constructor(config: SinkConfig, sink?: EventSink) {
    const { kind, feeds, counter, active, ...base } = config;
    super({ ...base, type: 'sink', monthlyCost: 0, workerThreads: 1, baseLatencyMs: 1, errorRate: 0 }, sink);
    this.kind = kind;
    this.feeds = feeds;
    this.counter = counter ?? COUNTERS[kind];
    this.active = active ?? kind !== 'sniffer';
  }

  /** What this sink copies from a request at `moment`, in request units. `plainWire`: it arrived over a wire without TLS. */
  inspect(request: Request, moment: Moment, plainWire: boolean): number {
    if (!this.active) return 0;
    const copied = (() => {
      switch (this.kind) {
        case 'history':
          return moment === 'spawn' && request.urlSecret;
        case 'proxy-log':
        case 'server-log':
          return moment === 'accept' && request.urlSecret;
        case 'sniffer':
          return moment === 'accept' && plainWire && (request.urlSecret || request.bodySecret);
        case 'scanner':
          return moment === 'terminal' && request.status === 500 && request.detailedError;
        case 'logging':
          return moment === 'terminal' && request.status === 500 && !request.detailedError;
      }
    })();
    if (!copied) return 0;
    this.collected += request.weight;
    return request.weight;
  }
}

/** What one tap copied: the counter to add it to, how much, and the key particle flying to the sink. */
export interface Copy { counter: string | undefined; weight: number; transit: Transit }

/** Gives every sink tapping `at` a look at a request passing it. Copies feed the sink's attacker here; the caller counts and draws them. */
export function inspectTaps(topology: Topology, moment: Moment, request: Request, at: string, atMs: number, from: string | undefined, nextId: () => number): Copy[] {
  const copies: Copy[] = [];
  for (const sinkId of topology.taps(at)) {
    const sink = topology.nodes.get(sinkId);
    if (!(sink instanceof SinkNode)) continue;
    const weight = sink.inspect(request, moment, from !== undefined && !topology.link(from, at)?.tls);
    if (weight <= 0) continue;
    if (sink.feeds) topology.clients.get(sink.feeds)?.steal(weight);
    const key = new Request({ id: nextId(), kind: 'leak', weight, bornMs: atMs });
    copies.push({ counter: sink.counter, weight, transit: { request: key, from: at, to: sinkId, departMs: atMs, atMs: atMs + 1, response: false } });
  }
  return copies;
}
