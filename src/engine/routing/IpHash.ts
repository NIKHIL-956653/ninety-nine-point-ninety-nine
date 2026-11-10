import type { Request } from '../core/Request';
import type { Balancer } from './RoundRobin';

/** FNV-1a with a final avalanche, 32 bits: the same string always lands on the same number, in every browser and every replay. */
export function hash32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Short, similar strings ("a#1", "a#2") come out of FNV close together; mix them apart (murmur3's finalizer).
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/** The session key a balancer hashes: the user (their address), or the data key when there is no user. */
export const sessionKey = (request: Request): string => (request.user !== 0 ? `u${request.user}` : `k${request.key ?? 0}`);

/**
 * hash(clientIP) mod n: one user always reaches the same server, so a session store is not needed,
 * until n changes and about n/(n+1) of users are remapped, or many users share one NAT address (level 5.3).
 */
export class IpHash implements Balancer {
  pick(request: Request, pool: readonly string[]): string | undefined {
    return pool.length === 0 ? undefined : pool[hash32(sessionKey(request)) % pool.length];
  }
}
