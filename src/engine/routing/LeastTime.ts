import type { Request } from '../core/Request';
import type { Balancer, PoolStats } from './RoundRobin';

/** Smoothing of each server's response time, applied by the balancer node on every answer. */
export const RT_ALPHA = 0.2;

/** argmin ewmaRT · (inflight + 1): the server expected to answer soonest. Costs the most state; nothing in the notes breaks it. */
export class LeastTime implements Balancer {
  private next = 0;

  pick(_request: Request, pool: readonly string[], stats: PoolStats): string | undefined {
    if (pool.length === 0) return undefined;
    let best: string | undefined;
    let soonest = Number.POSITIVE_INFINITY;
    for (let n = 0; n < pool.length; n++) {
      const id = pool[(this.next + n) % pool.length];
      if (id === undefined) continue;
      // A server that has never answered is assumed as fast as the fastest known one.
      const expected = Math.max(1, stats.rtMs(id)) * (stats.inflight(id) + 1);
      if (expected < soonest) [best, soonest] = [id, expected];
    }
    this.next = (this.next + 1) % pool.length;
    return best;
  }
}
