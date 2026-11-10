import type { Routing } from '../core/HopRouter';
import type { Request } from '../core/Request';
import type { EventSink } from '../metrics/LogEvents';
import { NodeBase, type NodeConfig } from './NodeBase';

/** Pass-through nodes add a millisecond and keep their rate under any load. */
export const FORWARDER = { baseLatencyMs: 1, errorRate: 0, degradationCurve: { knee: 0.8, kappa: 0 } };
export type ForwarderConfig = Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs' | 'errorRate' | 'degradationCurve'> & {
  /** Requests per second it can forward. Default 20,000. */
  maxRps?: number;
};

/** One slice of the key space and the server it is nailed to. */
export interface KeyRange {
  /** Keys up to and including this one take this route. Keys are 1-based ranks (A = 1 ... Z = 26). */
  upTo: number;
  to: string;
}

export interface StaticRouterConfig extends ForwarderConfig {
  /** In ascending order of `upTo`. A key past the last range takes the last route. */
  ranges: KeyRange[];
}

/** A sign on the wall: fixed key ranges to fixed servers. It never looks at load, which is the lesson. */
export class StaticRouterNode extends NodeBase implements Routing {
  readonly answers = false;
  ranges: KeyRange[];

  constructor(config: StaticRouterConfig, sink?: EventSink) {
    const { ranges, maxRps = 20_000, ...base } = config;
    super({ ...base, ...FORWARDER, type: 'static-router', workerThreads: maxRps / 1000 }, sink);
    this.ranges = ranges;
  }

  route(request: Request, targets: readonly string[]): string | undefined {
    const key = request.key ?? 1;
    const range = this.ranges.find((r) => key <= r.upTo) ?? this.ranges[this.ranges.length - 1];
    return range && targets.includes(range.to) ? range.to : undefined;
  }
}
