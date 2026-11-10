import type { Request } from '../core/Request';

/** How a load balancer picks one server from its healthy pool. One small class per algorithm (blueprint 2.3). */

/** What the balancer knows about each server, kept by the Load Balancer node. */
export interface PoolStats {
  /** Configured weight. Default 1. */
  weight(id: string): number;
  /** Requests placed there and not yet finished. */
  inflight(id: string): number;
  /** Smoothed response time of its answers, ms. 0 until it has answered. */
  rtMs(id: string): number;
  /** Where it is, for Geo routing. */
  region(id: string): string | undefined;
}

export interface Balancer {
  /** The chosen server, or undefined when the pool is empty. */
  pick(request: Request, pool: readonly string[], stats: PoolStats): string | undefined;
}

/** i = (i + 1) mod n. One counter, no knowledge of the servers: it fails when they differ in size (level 5.1). */
export class RoundRobin implements Balancer {
  private next = 0;

  pick(_request: Request, pool: readonly string[]): string | undefined {
    if (pool.length === 0) return undefined;
    const chosen = pool[this.next % pool.length];
    this.next = (this.next + 1) % pool.length;
    return chosen;
  }
}
