import { type Request, Status } from '../core/Request';
import { BROWSER_TTL_CAP_MS, RecordCache } from './DnsNodes';
import type { Shared } from './NodeFactory';

/**
 * The front door of a Traffic Source (World 1): which wire a request leaves on. Names are
 * resolved through a wired resolver, with per-user browser and OS caches in front of it;
 * 301s are remembered per user; 302s are followed every time.
 */

export interface FrontDoorConfig {
  /** Each user's browser keeps records for min(TTL, 60 s). */
  browserCache?: boolean;
  /** Each user's OS keeps records for their full TTL. */
  osCache?: boolean;
  /** Where a login puts its username and password. 'url' is what every log on the way copies. Default 'body'. */
  credentialsIn?: 'url' | 'body';
  /** Send partial updates as PATCH instead of PUT. Default false. */
  patchForPartial?: boolean;
}

export class ClientRouting {
  browserCache: boolean;
  osCache: boolean;
  credentialsIn: 'url' | 'body';
  patchForPartial: boolean;
  /** Caches by user: one browser and one OS each. */
  private readonly browsers = new Map<number, RecordCache>();
  private readonly systems = new Map<number, RecordCache>();
  /** Where a 301 sent each user's host, remembered for good. */
  private readonly moved = new Map<string, string>();

  constructor(config: FrontDoorConfig, private readonly shared: Shared, private readonly wires: () => readonly string[]) {
    this.browserCache = config.browserCache ?? false;
    this.osCache = config.osCache ?? false;
    this.credentialsIn = config.credentialsIn ?? 'body';
    this.patchForPartial = config.patchForPartial ?? false;
  }

  /** Stamps a new request with what the source knows about it: where its secrets travel, and which verb a partial update uses. */
  prepare(request: Request): void {
    const { mix } = request;
    if (!mix) return;
    if (mix.credentials) {
      request.urlSecret = this.credentialsIn === 'url';
      request.bodySecret = !request.urlSecret;
    }
    if (this.patchForPartial && mix.partial && mix.endpoint?.startsWith('PUT ')) request.mix = { ...mix, endpoint: mix.endpoint.replace('PUT ', 'PATCH ') };
  }

  /** The wire a request leaves on: a remembered redirect, a cached address, the resolver, or the first plain wire. */
  route(request: Request, targets: readonly string[]): string | undefined {
    const resolver = targets.find((id) => this.shared.types.get(id) === 'dns-resolver');
    const remembered = this.moved.get(`${request.user}|${request.host ?? ''}`);
    if (remembered !== undefined && targets.includes(remembered)) return remembered;
    if (resolver === undefined || request.host === undefined || request.kind === 'bot') return targets.find((id) => id !== resolver);
    const cached = this.cached(request.user, request.host, request.bornMs);
    if (cached === undefined) {
      request.lookup = true;
      return resolver;
    }
    return this.addressed(request, cached, targets);
  }

  /** An answer is back at the source: a resolved name or a redirect sends it on; anything else is done. May fail the request itself. */
  resume(request: Request, atMs: number): string | undefined {
    const targets = this.wires();
    if (request.lookup) {
      request.lookup = false;
      const { dns, host = '' } = request;
      if (!dns) return this.fail(request, atMs); // the name does not exist
      if (this.browserCache) this.cache(this.browsers, request.user).put(host, dns.address, Math.min(dns.ttlMs, BROWSER_TTL_CAP_MS), atMs);
      if (this.osCache) this.cache(this.systems, request.user).put(host, dns.address, dns.ttlMs, atMs);
      return this.addressed(request, dns.address, targets) ?? this.fail(request, atMs);
    }
    if (request.redirect) {
      const { to, permanent } = request.redirect;
      request.redirect = undefined;
      if (permanent) this.moved.set(`${request.user}|${request.host ?? ''}`, to);
      return targets.includes(to) ? to : this.fail(request, atMs);
    }
    return undefined;
  }

  /** Forgets every cached record (a chaos event, or the player flushing). */
  flush(): void {
    for (const cache of [...this.browsers.values(), ...this.systems.values()]) cache.flush();
  }

  private cached(user: number, host: string, nowMs: number): string | undefined {
    return (this.browserCache ? this.browsers.get(user)?.get(host, nowMs) : undefined) ?? (this.osCache ? this.systems.get(user)?.get(host, nowMs) : undefined);
  }

  private cache(caches: Map<number, RecordCache>, user: number): RecordCache {
    const cache = caches.get(user) ?? new RecordCache();
    caches.set(user, cache);
    return cache;
  }

  /** The wire to the node at `address`. A moved server is still sent to, and refuses: that is the stale-record lesson. */
  private addressed(request: Request, address: string, targets: readonly string[]): string | undefined {
    const [id] = address.split('#');
    if (id === undefined || !targets.includes(id)) return undefined;
    request.address = address;
    return id;
  }

  private fail(request: Request, atMs: number): undefined {
    request.complete(Status.Unavailable, atMs);
    return undefined;
  }
}
