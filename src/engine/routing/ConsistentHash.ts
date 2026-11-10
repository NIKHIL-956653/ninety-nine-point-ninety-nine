import type { Request } from '../core/Request';
import { hash32, sessionKey } from './IpHash';
import type { Balancer } from './RoundRobin';

/** Virtual nodes per server: imbalance falls as 1/√V. */
export const VNODES = 100;

/**
 * A ring of 2³² points with V virtual nodes per server at hash(id#v); a key goes to the first
 * vnode clockwise. Adding a server remaps about 1/(n+1) of the keys instead of n/(n+1).
 */
export class ConsistentHash implements Balancer {
  private ring: { point: number; id: string }[] = [];
  private members = '';

  pick(request: Request, pool: readonly string[]): string | undefined {
    if (pool.length === 0) return undefined;
    this.rebuild(pool);
    const point = hash32(sessionKey(request));
    // Binary search for the first vnode at or past the key; wrap to the first vnode of the ring.
    let [low, high] = [0, this.ring.length];
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((this.ring[mid]?.point ?? 0) < point) low = mid + 1;
      else high = mid;
    }
    return (this.ring[low] ?? this.ring[0])?.id;
  }

  /** The share of the ring each server owns, 0..1: the Ring view draws this. */
  shares(pool: readonly string[]): Map<string, number> {
    this.rebuild(pool);
    const shares = new Map<string, number>();
    this.ring.forEach((vnode, i) => {
      const previous = i === 0 ? (this.ring[this.ring.length - 1]?.point ?? 0) - 2 ** 32 : (this.ring[i - 1]?.point ?? 0);
      shares.set(vnode.id, (shares.get(vnode.id) ?? 0) + (vnode.point - previous) / 2 ** 32);
    });
    return shares;
  }

  private rebuild(pool: readonly string[]): void {
    const members = pool.join('|');
    if (members === this.members) return;
    this.members = members;
    this.ring = pool.flatMap((id) => Array.from({ length: VNODES }, (_, v) => ({ point: hash32(`${id}#${v}`), id }))).sort((a, b) => a.point - b.point);
  }
}
