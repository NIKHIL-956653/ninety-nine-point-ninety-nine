import { type Request, Status } from '../core/Request';
import type { Rng } from '../core/Rng';
import { TICK_MS, msToTicks, perTick } from '../core/Tick';
import type { EventSink, LogCode, LogEvent, LogFields, LogLevel } from '../metrics/LogEvents';
import { Capacity, type DegradationCurve } from '../queue/Capacity';
import { type QueueMode, WorkQueue } from '../queue/WorkQueue';

/** Every node on the board is this state machine (blueprint 2.1): a bounded queue in front of a capacity. */

export type { EventSink, LogEvent as NodeEvent } from '../metrics/LogEvents';
export type Health = 'healthy' | 'hot' | 'critical' | 'dead';
export const HOT_RHO = 0.7;
export const CRITICAL_RHO = 0.85;
export const healthFor = (rho: number): Exclude<Health, 'dead'> =>
  rho > CRITICAL_RHO ? 'critical' : rho >= HOT_RHO ? 'hot' : 'healthy';

export interface NodeConfig {
  id: string;
  type: string;
  workerThreads: number;
  baseLatencyMs: number;
  monthlyCost: number;
  maxQueueSize?: number; // work units; default: one second of work at nominal capacity, tracking tier changes
  degradationCurve?: DegradationCurve;
  errorRate?: number; // share of completed requests that fail with 500; default 0.001
  bootMs?: number; // downtime after a crash; default 5000
  queueMode?: QueueMode;
  shedTimedOut?: boolean;
}

/** `exitMs` is when the request leaves this node: queue wait + service time after it arrived. */
export type Served = { request: Request; exitMs: number };

export interface StepResult {
  served: Served[]; // completed here; forward each to its next hop at exitMs
  failed: Request[]; // terminal 500s from error injection: whole requests, or the failed part of a bundle
  shed: Request[]; // zombies discarded for free by load shedding
  dropped: Request[]; // terminal 503s: the queue lost to a crash this tick
  zombieWeight: number; // request units of capacity burned on callers that had already timed out
  spawned?: { request: Request; to: string }[]; // requests this node originates this tick (health probes)
}

export class NodeBase {
  readonly id: string;
  readonly type: string;
  readonly capacity: Capacity;
  readonly queue: WorkQueue<Request>;
  monthlyCost: number;
  errorRate: number;
  bootMs: number;
  throttle = 1; // multiplier on C_eff (thermalThrottle)
  silent = false; // dead and unreachable: traffic sent here vanishes and times out, instead of being refused with a 503
  // Memory and disk in use, 0..1, and their growth per second (memoryLeak, diskFill).
  mem = 0;
  memRatePerS = 0;
  disk = 0;
  diskRatePerS = 0;
  private state: Health = 'healthy';
  private reviveTick = 0;
  private offered = 0;
  private rejected = 0;
  private readonly autoQueue: boolean;

  constructor(config: NodeConfig, private readonly sink: EventSink = () => undefined) {
    this.id = config.id;
    this.type = config.type;
    this.capacity = new Capacity(config.workerThreads, config.baseLatencyMs, config.degradationCurve);
    this.autoQueue = config.maxQueueSize === undefined;
    this.queue = new WorkQueue<Request>({
      maxSize: config.maxQueueSize ?? this.capacity.nominal,
      mode: config.queueMode ?? 'fifo',
      shedTimedOut: config.shedTimedOut ?? false,
    });
    this.monthlyCost = config.monthlyCost;
    this.errorRate = config.errorRate ?? 0.001;
    this.bootMs = config.bootMs ?? 5000;
  }

  get health(): Health { return this.state; }
  get alive(): boolean { return this.state !== 'dead'; }
  get rho(): number { return this.capacity.rho; }
  get maxRPS(): number { return this.capacity.nominal; } // nominal capacity C
  get effectiveRPS(): number { return this.capacity.effective * this.throttle; } // C_eff after degradation and throttling
  get diskFull(): boolean { return this.disk >= 1; }
  /** Work units a request costs here. Its weight, unless a node type prices some requests higher (database writes, CPU-heavy jobs). */
  protected work(request: Request): number { return request.weight; }
  /** Service time of one request here once its turn comes: S per unit of work. */
  protected serviceMs(request: Request, work: number): number { return (this.capacity.serviceMs * work) / request.weight; }

  /** Admission. False means dead or full: the caller answers 503 or fails over. A subclass may instead answer the request itself and return true. */
  accept(request: Request, nowMs: number): boolean {
    if (!this.alive) return false;
    const work = this.work(request);
    this.offered += work;
    request.eager = this.queue.depth < this.capacity.workers; // a free worker: service starts on arrival
    if (!this.queue.offer(request, work)) {
      this.rejected += work;
      return false;
    }
    request.enter(this.id, nowMs);
    return true;
  }

  /** One tick: reboot if due, update rho and resources, then spend the budget. Call after this tick's accept()s. */
  step(tick: number, rng: Rng): StepResult {
    const out: StepResult = { served: [], failed: [], shed: [], dropped: [], zombieWeight: 0 };
    if (!this.alive) {
      if (tick < this.reviveTick) return out;
      this.mem = 0;
      this.silent = false;
      this.setHealth(tick, 'healthy', 'NODE_UP');
    }
    this.capacity.observe(this.offered);
    const { depth, maxSize: max } = this.queue;
    if (this.rejected > 0) this.emit(tick, 'error', 'QUEUE_FULL', { count: this.rejected, depth, max });
    this.offered = this.rejected = 0;

    const diskWasFull = this.diskFull;
    this.disk = Math.min(1, this.disk + perTick(this.diskRatePerS));
    if (this.diskFull && !diskWasFull) this.emit(tick, 'error', 'DISK_FULL', {});
    this.mem = Math.min(1, this.mem + perTick(this.memRatePerS));
    if (this.mem >= 1) return { ...out, dropped: this.crash(tick, 'OOM') };

    this.setHealth(tick, healthFor(this.rho));
    if (this.autoQueue) this.queue.maxSize = this.capacity.nominal;
    const cEff = this.effectiveRPS;
    const work = this.queue.process(perTick(cEff));
    out.shed = work.shed;
    for (const done of work.completed) this.finish(done.item, done.work, (tick + done.at) * TICK_MS, cEff, rng, out);
    return out;
  }

  /** Kills the node: the queue is lost as 503s, capacity is zero, and it boots empty after `downMs`. `silent`: it also stops answering at all. */
  crash(tick: number, code: 'NODE_DOWN' | 'OOM' = 'NODE_DOWN', downMs = this.bootMs, silent = false): Request[] {
    const dropped = this.queue.drain().filter((request) => request.complete(Status.Unavailable, tick * TICK_MS));
    this.setHealth(tick, 'dead', code, { dropped: dropped.length, downMs });
    this.reviveTick = tick + msToTicks(downMs);
    this.silent = silent;
    this.capacity.reset();
    this.offered = this.rejected = 0;
    return dropped;
  }

  /**
   * The queue is fluid: its last unit drained at `drainedMs`, so its service began work / C_eff earlier and takes its
   * service time from there. A request that found a free worker started on arrival, even if a node downstream
   * handed it back after this node's turn in the tick had passed.
   */
  private finish(request: Request, work: number, drainedMs: number, cEff: number, rng: Rng, out: StepResult): void {
    const startMs = request.eager ? request.hopEnterMs : Math.max(request.hopEnterMs, drainedMs - (work * 1000) / cEff);
    const exitMs = startMs + this.serviceMs(request, work);
    request.leave(startMs, exitMs);
    if (request.zombie) {
      out.zombieWeight += request.weight;
      return;
    }
    const bad = this.errorRate > 0 ? Math.min(request.weight, rng.round(request.weight * this.errorRate)) : 0;
    if (bad > 0) {
      const failure = bad < request.weight ? request.fork(bad) : request;
      failure.complete(Status.ServerError, exitMs);
      out.failed.push(failure);
      if (failure === request) return;
    }
    out.served.push({ request, exitMs });
  }

  private setHealth(tick: number, next: Health, code: LogCode = 'HEALTH_CHANGE', fields: LogFields = {}): void {
    if (next === this.state) return;
    const level = next === 'dead' ? 'error' : next === 'critical' ? 'warn' : 'info';
    this.emit(tick, level, code, { from: this.state, to: next, ...fields });
    this.state = next;
  }

  protected emit(tick: number, level: LogLevel, code: LogCode, fields: LogFields): void {
    this.sink({ tick, nodeId: this.id, level, code, fields } satisfies LogEvent);
  }
}
