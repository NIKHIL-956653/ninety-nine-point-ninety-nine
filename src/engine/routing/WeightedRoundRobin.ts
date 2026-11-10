import type { Request } from '../core/Request';
import type { Balancer, PoolStats } from './RoundRobin';

/**
 * Smooth weighted round robin (nginx's): cur[i] += w[i]; pick the largest; cur[pick] -= Σw.
 * A server of weight 3 gets three of every four requests, spread out rather than in a burst.
 * It fails when the weights go stale after a tier change.
 */
export class WeightedRoundRobin implements Balancer {
  private readonly current = new Map<string, number>();

  pick(_request: Request, pool: readonly string[], stats: PoolStats): string | undefined {
    if (pool.length === 0) return undefined;
    let total = 0;
    let best: string | undefined;
    for (const id of pool) {
      const weight = Math.max(0, stats.weight(id));
      total += weight;
      const score = (this.current.get(id) ?? 0) + weight;
      this.current.set(id, score);
      if (best === undefined || score > (this.current.get(best) ?? 0)) best = id;
    }
    if (best !== undefined) this.current.set(best, (this.current.get(best) ?? 0) - total);
    for (const id of this.current.keys()) if (!pool.includes(id)) this.current.delete(id);
    return best;
  }
}
