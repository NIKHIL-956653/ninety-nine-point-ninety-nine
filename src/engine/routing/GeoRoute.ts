import type { Request } from '../core/Request';
import type { Balancer, PoolStats } from './RoundRobin';

/** Round-trip time between two regions, ms. The same region is local. */
export type RttTable = Record<string, Record<string, number>>;

/** Inside one region, servers are still spread out. */
const INTER_REGION_DEFAULT_MS = 80;

/**
 * argmin RTT(clientRegion, serverRegion) over the healthy pool, next-nearest on failover.
 * A server without a region, or a request without one, is treated as local. It fails when
 * VPN users report the wrong region (level 5.4).
 */
export class GeoRoute implements Balancer {
  private next = 0;

  constructor(private readonly rtt: RttTable = {}) {}

  pick(request: Request, pool: readonly string[], stats: PoolStats): string | undefined {
    if (pool.length === 0) return undefined;
    const from = request.mix?.region;
    let best: string | undefined;
    let nearest = Number.POSITIVE_INFINITY;
    for (let n = 0; n < pool.length; n++) {
      const id = pool[(this.next + n) % pool.length];
      if (id === undefined) continue;
      const to = stats.region(id);
      const distance = from === undefined || to === undefined || from === to ? 0 : (this.rtt[from]?.[to] ?? INTER_REGION_DEFAULT_MS);
      if (distance < nearest) [best, nearest] = [id, distance];
    }
    this.next = (this.next + 1) % pool.length;
    return best;
  }
}
