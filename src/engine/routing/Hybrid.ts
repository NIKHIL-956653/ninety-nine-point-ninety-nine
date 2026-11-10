import type { Request } from '../core/Request';
import { hash32, sessionKey } from './IpHash';
import { LeastTime } from './LeastTime';
import type { Balancer, PoolStats } from './RoundRobin';

/**
 * Two stages: hash(session) picks a group of servers, Least Time picks within the group. Sessions
 * stay in their group, and a slow server inside a group still loses traffic. What breaks it is the
 * balancer itself dying (level 5.6).
 */
export class Hybrid implements Balancer {
  private readonly within = new LeastTime();

  /** `groups`: server ids by group. Servers in no group form one more group of their own. */
  constructor(private readonly groups: readonly (readonly string[])[]) {}

  pick(request: Request, pool: readonly string[], stats: PoolStats): string | undefined {
    if (pool.length === 0) return undefined;
    const live = this.groups.map((group) => group.filter((id) => pool.includes(id))).filter((group) => group.length > 0);
    const rest = pool.filter((id) => !this.groups.some((group) => group.includes(id)));
    if (rest.length > 0) live.push(rest);
    const group = live[hash32(sessionKey(request)) % live.length] ?? pool;
    return this.within.pick(request, group, stats);
  }
}
