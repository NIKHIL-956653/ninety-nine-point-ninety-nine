import type { Request } from '../core/Request';
import type { Balancer, PoolStats } from './RoundRobin';

/** argmin inflight, ties by round robin. It fails when a server is slow without being busy (level 5.2). */
export class LeastConnections implements Balancer {
  private next = 0;

  pick(_request: Request, pool: readonly string[], stats: PoolStats): string | undefined {
    if (pool.length === 0) return undefined;
    let best: string | undefined;
    let fewest = Number.POSITIVE_INFINITY;
    for (let n = 0; n < pool.length; n++) {
      const id = pool[(this.next + n) % pool.length];
      if (id === undefined) continue;
      const inflight = stats.inflight(id);
      if (inflight < fewest) [best, fewest] = [id, inflight];
    }
    this.next = (this.next + 1) % pool.length;
    return best;
  }
}
