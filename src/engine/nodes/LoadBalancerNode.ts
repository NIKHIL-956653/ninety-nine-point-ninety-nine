import type { Originator, Routing, Wired } from '../core/HopRouter';
import type { Request } from '../core/Request';
import type { Rng } from '../core/Rng';
import { msToTicks } from '../core/Tick';
import type { EventSink } from '../metrics/LogEvents';
import { ConsistentHash } from '../routing/ConsistentHash';
import { GeoRoute, type RttTable } from '../routing/GeoRoute';
import { DEFAULT_HEALTH, type HealthConfig, HealthChecker } from '../routing/HealthChecker';
import { Hybrid } from '../routing/Hybrid';
import { IpHash } from '../routing/IpHash';
import { LeastConnections } from '../routing/LeastConnections';
import { LeastTime, RT_ALPHA } from '../routing/LeastTime';
import { type Balancer, type PoolStats, RoundRobin } from '../routing/RoundRobin';
import { WeightedRoundRobin } from '../routing/WeightedRoundRobin';
import { type Reconfigurable, assignKnobs } from './Knobs';
import { NodeBase, type StepResult } from './NodeBase';

import { FORWARDER, type ForwarderConfig } from './StaticRouterNode';

export { type KeyRange, StaticRouterNode, type StaticRouterConfig } from './StaticRouterNode';

/** The Load Balancer: a pool of servers, an algorithm to pick from it, and the health checks that keep the pool honest. */

export const ALGORITHMS = ['round-robin', 'weighted-round-robin', 'least-connections', 'least-time', 'ip-hash', 'consistent-hash', 'geo', 'hybrid'] as const;
export type Algorithm = (typeof ALGORITHMS)[number];

export interface LoadBalancerConfig extends ForwarderConfig {
  algorithm?: Algorithm;
  health?: Partial<HealthConfig>;
  /** Server weights for weighted round robin. Default 1 each. */
  weights?: Record<string, number>;
  /** Region of each server, for Geo. */
  regions?: Record<string, string>;
  rtt?: RttTable;
  /** Server groups, for Hybrid. */
  groups?: string[][];
}

export class LoadBalancerNode extends NodeBase implements Routing, Originator, Wired, Reconfigurable {
  readonly answers = false;
  readonly checker: HealthChecker;
  /** The servers it is wired to, in wire order. The Pool panel shows one light for each. */
  pool: readonly string[] = [];
  weights: Record<string, number>;
  regions: Record<string, string>;
  rtt: RttTable;
  groups: string[][];
  private balancer: Balancer;
  private current: Algorithm;
  private readonly inflight = new Map<string, number>();
  private readonly rt = new Map<string, number>();

  constructor(config: LoadBalancerConfig, sink?: EventSink) {
    const { algorithm = 'round-robin', health, maxRps = 20_000, weights = {}, regions = {}, rtt = {}, groups = [], ...base } = config;
    super({ ...base, ...FORWARDER, type: 'load-balancer', workerThreads: maxRps / 1000 }, sink);
    this.checker = new HealthChecker(config.id, { ...DEFAULT_HEALTH, ...health }, sink);
    [this.weights, this.regions, this.rtt, this.groups] = [weights, regions, rtt, groups];
    this.current = algorithm;
    this.balancer = this.make(algorithm);
  }

  get algorithm(): Algorithm {
    return this.current;
  }
  set algorithm(next: Algorithm) {
    this.current = next;
    this.balancer = this.make(next);
  }

  /** Live settings: the algorithm, weights, groups and health-check parameters. */
  reconfigure(patch: Record<string, unknown>): void {
    assignKnobs(this, patch, ['weights', 'regions', 'rtt', 'groups']);
    if ('health' in patch) this.checker.config = { ...this.checker.config, ...(patch.health as Partial<HealthConfig>) };
    if (typeof patch.algorithm === 'string') this.algorithm = patch.algorithm as Algorithm;
  }

  /** The stats the algorithms read. */
  readonly stats: PoolStats = {
    weight: (id) => this.weights[id] ?? 1,
    inflight: (id) => this.inflight.get(id) ?? 0,
    rtMs: (id) => this.rt.get(id) ?? 0,
    region: (id) => this.regions[id],
  };

  rewire(targets: readonly { id: string }[]): void {
    this.pool = targets.map((target) => target.id);
  }

  route(request: Request): string | undefined {
    return this.place(request, this.balancer.pick(request, this.checker.healthy(this.pool), this.stats));
  }

  /** The chosen server refused the connection: pick again from the rest of the healthy pool. */
  reroute(request: Request, refused: string): string | undefined {
    this.finished(request, refused, false);
    return this.place(request, this.balancer.pick(request, this.checker.healthy(this.pool).filter((id) => id !== refused), this.stats));
  }

  /** Every request it placed ends up here once, however it ended: in-flight counts, response times and passive checks follow. */
  outcome(request: Request, atMs: number): void {
    const server = request.via?.server;
    if (server === undefined || request.via?.balancer !== this.id) return;
    const failed = request.status === undefined || request.status >= 500;
    this.finished(request, server, !failed);
    if (!failed && request.latencyMs !== undefined) this.rt.set(server, (this.rt.get(server) ?? 0) * (1 - RT_ALPHA) + (atMs - request.hopEnterMs) * RT_ALPHA);
  }

  override step(tick: number, rng: Rng): StepResult {
    const out = super.step(tick, rng);
    if (this.alive) out.spawned = this.checker.tick(tick, this.pool);
    return out;
  }

  receive(probe: Request, atMs: number): void {
    this.checker.answered(probe, atMs);
  }

  private place(request: Request, server: string | undefined): string | undefined {
    if (server === undefined || request.kind === 'probe') return server;
    request.via = { balancer: this.id, server };
    this.inflight.set(server, (this.inflight.get(server) ?? 0) + 1);
    return server;
  }

  private finished(request: Request, server: string, passed: boolean): void {
    this.inflight.set(server, Math.max(0, (this.inflight.get(server) ?? 0) - 1));
    this.checker.outcome(server, passed, msToTicks(request.doneMs ?? request.hopEnterMs));
  }

  private make(algorithm: Algorithm): Balancer {
    switch (algorithm) {
      case 'round-robin': return new RoundRobin();
      case 'weighted-round-robin': return new WeightedRoundRobin();
      case 'least-connections': return new LeastConnections();
      case 'least-time': return new LeastTime();
      case 'ip-hash': return new IpHash();
      case 'consistent-hash': return new ConsistentHash();
      case 'geo': return new GeoRoute(this.rtt);
      case 'hybrid': return new Hybrid(this.groups);
    }
  }
}
