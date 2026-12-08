import type { Routing, Wired } from '../core/HopRouter';
import type { Request } from '../core/Request';
import type { Rng } from '../core/Rng';
import { type Reconfigurable, assignKnobs } from './Knobs';
import { type EventSink, NodeBase, type NodeConfig, type StepResult } from './NodeBase';
import { type ContentType, ROW_BYTES, type Route, RouteTable } from './RouteTable';

export type { Route, Semantics } from './RouteTable';

/** The App Server (worker pool, tiers, Optimize Code, route table, CPU-heavy work) and the GPU Worker it can offload to. */

/** Worker threads per tier at the 20 ms base service time: 200 / 400 / 800 / 1,600 / 3,200 RPS. */
export const APP_TIERS = { S: 4, M: 8, L: 16, XL: 32, '2XL': 64 } as const;
export type AppTier = keyof typeof APP_TIERS;
export const APP_BASE_MS = 20;
/** A tier change restarts the instance: it serves nothing for this long. */
export const TIER_RESTART_MS = 5000;
/** Each Optimize Code use cuts service time by 30%, up to three times. */
export const OPTIMIZE_FACTOR = 0.7;
export const OPTIMIZE_USES = 3;
/** Parallelize splits a CPU-heavy job into this many chunks: the same total CPU, a quarter of the latency. */
export const PARALLEL_CHUNKS = 4;

export interface AppServerConfig extends Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs'> {
  /** Default S. Ignored for worker count when `workerThreads` is given. */
  tier?: AppTier;
  /** A custom pool, for machines outside the tier table (the Legacy Counter). */
  workerThreads?: number;
  /** Default 20. */
  baseLatencyMs?: number;
  /** Empty or omitted: every request is handled and passed downstream. */
  routes?: Route[];
  /** Split CPU-heavy jobs into chunks. Default off. */
  parallelize?: boolean;
  /** Body encodings its handlers read. Default: any. */
  accepts?: ContentType[];
  /** A legacy address: it answers every request with a 3xx to `to`. 301 is remembered by each client; 302 bounces every time. */
  redirect?: { to: string; permanent: boolean };
  /** What a 500 says. 'detailed' names the database host, which a scanner reads. Default 'generic'. */
  errorBody?: 'detailed' | 'generic';
}

const KNOBS = ['routes', 'accepts', 'parallelize', 'redirect', 'errorBody'] as const;

export class AppServerNode extends NodeBase implements Routing, Wired, Reconfigurable {
  readonly answers = true;
  tier: AppTier | undefined;
  readonly table: RouteTable;
  parallelize: boolean;
  redirect: { to: string; permanent: boolean } | undefined;
  errorBody: 'detailed' | 'generic';
  private optimizations = 0;
  /** What it is wired to: a GPU Worker for heavy jobs, and a store (or next service) for everything else. */
  private gpu: string | undefined;
  private downstream: string | undefined;
  /** Every store it is wired to, so a route may name one. */
  stores: string[] = [];

  constructor(config: AppServerConfig, sink?: EventSink) {
    const { tier, routes, workerThreads, baseLatencyMs, parallelize, accepts, redirect, errorBody, ...base } = config;
    const workers = workerThreads ?? APP_TIERS[tier ?? 'S'];
    super({ ...base, type: 'app-server', workerThreads: workers, baseLatencyMs: baseLatencyMs ?? APP_BASE_MS }, sink);
    this.tier = workerThreads === undefined ? (tier ?? 'S') : undefined;
    this.table = new RouteTable(routes ?? [], accepts);
    this.parallelize = parallelize ?? false;
    this.redirect = redirect;
    this.errorBody = errorBody ?? 'generic';
  }

  get routes(): Route[] {
    return this.table.routes;
  }
  set routes(routes: Route[]) {
    this.table.routes = routes;
  }
  get accepts(): ContentType[] | undefined {
    return this.table.accepts;
  }

  /** Live settings: the route table, body encodings, Parallelize, the redirect and the error body. No restart. */
  reconfigure(patch: Record<string, unknown>): void {
    assignKnobs(this, patch, KNOBS);
    if ('accepts' in patch) this.table.accepts = patch.accepts as ContentType[] | undefined;
  }

  get optimizationsLeft(): number {
    return OPTIMIZE_USES - this.optimizations;
  }

  /** Better code, same machine: service time drops 30%. Returns false once all three uses are spent. */
  optimizeCode(): boolean {
    if (this.optimizationsLeft <= 0) return false;
    this.optimizations++;
    this.capacity.serviceMs *= OPTIMIZE_FACTOR;
    return true;
  }

  /**
   * Vertical scaling: a new worker pool at a new price, after a restart. The queue is lost,
   * and the caller must record each returned request as the 503 it now is.
   */
  setTier(tier: AppTier, monthlyCost: number, tick: number): Request[] {
    this.tier = tier;
    this.capacity.workers = APP_TIERS[tier];
    this.monthlyCost = monthlyCost;
    return this.crash(tick, 'NODE_DOWN', TIER_RESTART_MS);
  }

  rewire(targets: readonly { id: string; type: string }[]): void {
    this.gpu = targets.find((target) => target.type === 'gpu-worker')?.id;
    this.stores = targets.filter((target) => target.type !== 'gpu-worker').map((target) => target.id);
    this.downstream = this.stores[0];
  }

  /** 404, 405 and 400 are answered at the door: no handler means no work, however many workers are idle. A redirecting server bounces everything. */
  override accept(request: Request, nowMs: number): boolean {
    const refusal = this.alive && !this.redirect && request.kind !== 'probe' ? this.table.refusal(request) : undefined;
    if (refusal === undefined) return super.accept(request, nowMs);
    request.complete(refusal, nowMs);
    return true;
  }

  /** Next hop for a request this server has handled, or undefined when it answers by itself. The answer's payload is set here. */
  route(request: Request): string | undefined {
    if (request.kind === 'probe') return undefined;
    if (this.redirect) {
      request.redirect = { ...this.redirect };
      return undefined;
    }
    request.responseBytes = this.table.rows(request) * ROW_BYTES;
    if (this.offloads(request)) return this.gpu;
    const route = this.table.match(request);
    if (route?.downstream === false || request.mix?.dbReads === 0) return undefined;
    return route?.store !== undefined && this.stores.includes(route.store) ? route.store : this.downstream;
  }

  /** Served requests are checked for the two things no gate caught: a write that nulled fields, and a caller who should not have got in. */
  override step(tick: number, rng: Rng): StepResult {
    const out = super.step(tick, rng);
    for (const request of out.failed) request.detailedError = this.errorBody === 'detailed';
    let corrupt = 0;
    let unauthorized = 0;
    for (const { request } of out.served) {
      if (request.kind === 'probe' || this.redirect) continue;
      if (this.table.corrupts(request)) corrupt += request.weight;
      if (this.table.unauthorized(request)) unauthorized += request.weight;
    }
    if (corrupt > 0) this.emit(tick, 'warn', 'INTEGRITY', { counter: 'corruptRecords', count: corrupt });
    if (unauthorized > 0) this.emit(tick, 'warn', 'INTEGRITY', { counter: 'unauthorizedAccess', count: unauthorized });
    return out;
  }

  /** A CPU-heavy job costs its CPU time in workers, unless a GPU Worker is wired to take it. */
  protected override work(request: Request): number {
    const cpuMs = this.offloads(request) ? undefined : request.mix?.cpuMs;
    return cpuMs === undefined ? request.weight : (request.weight * cpuMs) / APP_BASE_MS;
  }

  /** Parallelize shortens a heavy job's latency without changing the work it costs. */
  protected override serviceMs(request: Request, work: number): number {
    const heavyHere = request.mix?.cpuMs !== undefined && !this.offloads(request);
    return super.serviceMs(request, work) / (heavyHere && this.parallelize ? PARALLEL_CHUNKS : 1);
  }

  private offloads(request: Request): boolean {
    return this.gpu !== undefined && request.mix?.cpuMs !== undefined;
  }
}

/** GPU time for a job is a tenth of its CPU time. */
export const GPU_SPEEDUP = 10;
const GPU_BASE_MS = 40;
/** Parallel streams on one GPU Worker: 600 forty-millisecond jobs a second. */
const GPU_STREAMS = 24;

export type GpuWorkerConfig = Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs'>;

/** Compute-heavy jobs, ten times faster than a CPU does them. It answers the app server that sent the job. */
export class GpuWorkerNode extends NodeBase {
  constructor(config: GpuWorkerConfig, sink?: EventSink) {
    super({ ...config, type: 'gpu-worker', workerThreads: GPU_STREAMS, baseLatencyMs: GPU_BASE_MS }, sink);
  }

  protected override work(request: Request): number {
    return (request.weight * (request.mix?.cpuMs ?? GPU_BASE_MS * GPU_SPEEDUP)) / GPU_SPEEDUP / GPU_BASE_MS;
  }
}
