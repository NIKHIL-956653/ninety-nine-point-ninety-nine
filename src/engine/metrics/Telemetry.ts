import { type Request, type StatusClass, isFailure, statusClass } from '../core/Request';
import { TICKS_PER_SECOND } from '../core/Tick';
import type { NodeBase } from '../nodes/NodeBase';
import { Histogram, WINDOW_TICKS, WindowedHistogram } from '../queue/Histogram';

/** What the run measured: level-wide totals for the SLA, and one sample per tick of every series the HUD and the Debugger plot. */

/** One level at 20 ticks per second: 180 s. */
export const SERIES_TICKS = 3600;

/** A fixed-size history of one metric, one sample per tick. The oldest sample is overwritten first. */
export class Series {
  private readonly data: Float32Array;
  private written = 0;

  constructor(capacity = SERIES_TICKS) {
    this.data = new Float32Array(capacity);
  }

  push(value: number): void {
    this.data[this.written % this.data.length] = value;
    this.written++;
  }

  get length(): number {
    return Math.min(this.written, this.data.length);
  }

  /** Sample `index` of those still held: 0 is the oldest, length - 1 the newest. */
  at(index: number): number {
    const start = this.written > this.data.length ? this.written % this.data.length : 0;
    return this.data[(start + index) % this.data.length] ?? 0;
  }

  get last(): number {
    return this.length === 0 ? 0 : this.at(this.length - 1);
  }
}

export const HUD_METRICS = ['okRps', 'clientErrorRps', 'failedRps', 'p50', 'p95', 'p99', 'availability', 'burn'] as const;
export type HudMetric = (typeof HUD_METRICS)[number];
export const NODE_METRICS = ['rho', 'queueDepth', 'mem', 'disk'] as const;
export type NodeMetric = (typeof NODE_METRICS)[number];

const seriesFor = <K extends string>(names: readonly K[]): Record<K, Series> =>
  Object.fromEntries(names.map((name) => [name, new Series()])) as Record<K, Series>;

export class Telemetry {
  /** Latency of every request that succeeded, over the whole level. The SLA's p99 reads this. */
  readonly latency = new Histogram();
  /** The same, over the last 5 seconds. The HUD's sparklines read this. */
  readonly recentLatency = new WindowedHistogram();
  /** Request units that reached a final status, and how many of those count against availability. */
  terminal = 0;
  failed = 0;
  readonly byClass: Record<StatusClass, number> = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };
  /** Integrity counters named by levels: stale reads, lost writes, double spends. */
  readonly counters = new Map<string, number>();
  readonly hud = seriesFor(HUD_METRICS);
  readonly nodes = new Map<string, Record<NodeMetric, Series>>();
  /** Availability over the last 5 seconds: 1 when nothing finished. */
  recentAvailability = 1;

  /** This tick so far: [ok, client errors, failures], in request units. */
  private tick = [0, 0, 0];
  /** The same three, per tick over the last second: the HUD's RPS is their sum, so 3 RPS reads 3, not 0, 0, 20. */
  private readonly second = [0, 1, 2].map(() => new Float64Array(TICKS_PER_SECOND));
  private readonly ringTotal = new Float64Array(WINDOW_TICKS);
  private readonly ringFailed = new Float64Array(WINDOW_TICKS);
  private cursor = 0;

  /** `functional`: endpoints the brief lists as requirements, where a 4xx is a failure. */
  constructor(private readonly functional: ReadonlySet<string> = new Set()) {}

  /** A request's status counts against availability here: 5xx, timeouts, and 4xx on functional endpoints. */
  failure(request: Request): boolean {
    return request.status !== undefined && isFailure(request.status, this.functional.has(request.endpoint ?? ''));
  }

  /** Records a request that has just reached its final status. Latency is measured only on the ones that succeeded. */
  record(request: Request): void {
    const { status, weight, latencyMs } = request;
    if (status === undefined || latencyMs === undefined) throw new Error(`Telemetry: request ${request.id} is still in flight`);
    const failed = this.failure(request);
    this.terminal += weight;
    this.byClass[statusClass(status)] += weight;
    if (failed) this.failed += weight;
    else {
      this.latency.add(latencyMs, weight);
      this.recentLatency.add(latencyMs, weight);
    }
    const slot = failed ? 2 : status >= 400 ? 1 : 0;
    this.tick[slot] = (this.tick[slot] ?? 0) + weight;
  }

  /** Adds to a named integrity counter. */
  count(name: string, amount = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + amount);
  }

  /** Level-wide availability: 1 - failed / terminal. */
  get availability(): number {
    return this.terminal > 0 ? 1 - this.failed / this.terminal : 1;
  }

  /** Closes the tick: samples every series, then opens the next slot of the 5-second windows. */
  endTick(nodes: Iterable<NodeBase>, burn: number): void {
    const [ok = 0, clientErrors = 0, failures = 0] = this.tick;
    this.ringTotal[this.cursor] = ok + clientErrors + failures;
    this.ringFailed[this.cursor] = failures;
    this.cursor = (this.cursor + 1) % WINDOW_TICKS;
    const total = this.ringTotal.reduce((sum, value) => sum + value, 0);
    const failed = this.ringFailed.reduce((sum, value) => sum + value, 0);
    this.recentAvailability = total > 0 ? 1 - failed / total : 1;

    const rps = this.second.map((ring, slot) => {
      ring[this.cursor % TICKS_PER_SECOND] = this.tick[slot] ?? 0;
      return ring.reduce((sum, value) => sum + value, 0);
    });
    this.hud.okRps.push(rps[0] ?? 0);
    this.hud.clientErrorRps.push(rps[1] ?? 0);
    this.hud.failedRps.push(rps[2] ?? 0);
    this.hud.p50.push(this.recentLatency.percentile(0.5));
    this.hud.p95.push(this.recentLatency.percentile(0.95));
    this.hud.p99.push(this.recentLatency.percentile(0.99));
    this.hud.availability.push(this.recentAvailability);
    this.hud.burn.push(burn);
    for (const node of nodes) {
      const series = this.nodes.get(node.id) ?? seriesFor(NODE_METRICS);
      this.nodes.set(node.id, series);
      series.rho.push(node.rho);
      series.queueDepth.push(node.queue.depth);
      series.mem.push(node.mem);
      series.disk.push(node.disk);
    }
    this.recentLatency.advance();
    this.tick = [0, 0, 0];
  }
}
