import type { Originator, Recursor, Routing, Wired } from '../core/HopRouter';
import { Request } from '../core/Request';
import type { Rng } from '../core/Rng';
import { TICK_MS } from '../core/Tick';
import { type Reconfigurable, assignKnobs } from './Knobs';
import { type EventSink, NodeBase, type NodeConfig, type StepResult } from './NodeBase';
import { RecordCache } from './RecordCache';
import type { Shared } from './NodeFactory';

/**
 * The DNS set (blueprint 1.1, 1.2): a recursive Resolver that walks Root → TLD → Authoritative for
 * a name it has not cached, and the zone that holds the records. A lookup is the request itself,
 * flagged `lookup`, so its time up the chain is part of the latency the player sees.
 */

export { BROWSER_TTL_CAP_MS, RecordCache } from './RecordCache';
/** A resolver refreshes a record it is still being asked for when this much of its TTL is left, so nobody waits at expiry. */
const PREFETCH_SHARE = 0.1;
const PREFETCH_MIN_MS = 500;

/** DNS servers answer in 2 ms and never run short of capacity on these boards. */
const DNS = { baseLatencyMs: 2, errorRate: 0, degradationCurve: { knee: 0.8, kappa: 0 } };
type DnsConfig = Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs' | 'errorRate' | 'degradationCurve'>;

export interface ResolverConfig extends DnsConfig {
  /** Keep answers for their TTL. Off: every lookup walks the whole chain. */
  cache?: boolean;
}

/**
 * The recursive resolver: answers from its cache, or walks the chain and then caches what it
 * learned. A record still in demand is refreshed shortly before it expires, by a lookup of the
 * resolver's own, so a popular name never makes anyone wait at the expiry.
 */
export class DnsResolverNode extends NodeBase implements Routing, Recursor, Originator, Wired, Reconfigurable {
  readonly answers = true;
  cache: boolean;
  readonly records = new RecordCache();
  /** Hits and misses so far, for the card. */
  hits = 0;
  misses = 0;
  private chain: Partial<Record<'root' | 'tld' | 'auth', string | undefined>> = {};
  private readonly refreshing = new Set<string>();
  private readonly inFlight = new Set<string>();
  private nextId = -500_000;

  constructor(config: ResolverConfig, sink?: EventSink) {
    const { cache = false, ...base } = config;
    super({ ...base, ...DNS, type: 'dns-resolver', workerThreads: 100 }, sink);
    this.cache = cache;
  }

  reconfigure(patch: Record<string, unknown>): void {
    assignKnobs(this, patch, ['cache']);
    if (!this.cache) this.records.flush();
  }

  rewire(targets: readonly { id: string; type: string }[]): void {
    const of = (type: string): string | undefined => targets.find((target) => target.type === type)?.id;
    this.chain = { root: of('dns-root'), tld: of('dns-tld'), auth: of('dns-auth') };
  }

  /** A public resolver is warm: at Start Traffic it already holds the names the level will ask for, straight from its zone. */
  warm(hosts: readonly string[], zones: ReadonlyMap<string, DnsAuthoritativeNode>): void {
    const zone = zones.get(this.chain.auth ?? '');
    if (!this.cache || !zone) return;
    for (const host of hosts) {
      const answer = zone.answer(host);
      if (answer) this.records.put(host, answer.address, answer.ttlMs, 0);
    }
  }

  /** After its own 2 ms: a cached answer goes straight back; otherwise the lookup starts up the chain. */
  route(request: Request): string | undefined {
    const name = request.host ?? '';
    const cached = this.cache ? this.records.lookup(name, request.hopEnterMs) : undefined;
    if (cached !== undefined) {
      this.hits += request.weight;
      request.dns = { address: cached.address, ttlMs: cached.ttlMs };
      if (cached.ttlMs < Math.max(PREFETCH_MIN_MS, cached.issuedMs * PREFETCH_SHARE)) this.refreshing.add(name);
      return undefined;
    }
    this.misses += request.weight;
    request.dnsStage = 1;
    return this.chain.root;
  }

  /** An answer is back from one server of the chain: on to the next, or home with the record. */
  resume(request: Request, _from: string, atMs: number): string | undefined {
    if (request.dnsStage === 1) {
      request.dnsStage = 2;
      return this.chain.tld;
    }
    if (request.dnsStage === 2) {
      request.dnsStage = 3;
      return this.chain.auth;
    }
    request.dnsStage = 0;
    if (this.cache && request.dns && request.host !== undefined) this.records.put(request.host, request.dns.address, request.dns.ttlMs, atMs);
    return undefined;
  }

  /** Refresh lookups go out at the start of the tick they were asked for, straight to the root. */
  override step(tick: number, rng: Rng): StepResult {
    const out = super.step(tick, rng);
    const { root } = this.chain;
    if (!this.alive || root === undefined || this.refreshing.size === 0) return out;
    out.spawned = [...this.refreshing].filter((name) => !this.inFlight.has(name)).map((host) => {
      this.inFlight.add(host);
      const request = new Request({ id: this.nextId--, kind: 'dns', weight: 1, bornMs: tick * TICK_MS, mix: { kind: 'dns', share: 1, host } });
      request.lookup = true;
      request.dnsStage = 1;
      return { request, to: root };
    });
    return out;
  }

  /** A refresh is home: resume() has already cached it. */
  receive(request: Request): void {
    this.refreshing.delete(request.host ?? '');
    this.inFlight.delete(request.host ?? '');
  }
}

/** Root (13 replicas) and TLD servers: they refer the resolver one step further down, which here is just an answer. */
export class DnsServerNode extends NodeBase {
  constructor(type: 'dns-root' | 'dns-tld', config: DnsConfig, sink?: EventSink) { super({ ...config, ...DNS, type, workerThreads: type === 'dns-root' ? 13 * 100 : 200 }, sink); }
}

export interface AuthoritativeConfig extends DnsConfig {
  /** Host name → the node that serves it. "*" matches any name without a record of its own. */
  zone: Record<string, string>;
  /** How long a record may be cached. */
  ttlS: number;
}

/** The authoritative server for the zone: it answers with the current address of the node each name points at. */
export class DnsAuthoritativeNode extends NodeBase implements Routing, Reconfigurable {
  readonly answers = true;
  zone: Record<string, string>;
  ttlS: number;

  constructor(config: AuthoritativeConfig, sink: EventSink | undefined, private readonly shared: Shared) {
    const { zone, ttlS, ...base } = config;
    super({ ...base, ...DNS, type: 'dns-auth', workerThreads: 100 }, sink);
    this.zone = zone;
    this.ttlS = ttlS;
  }

  /** Live settings: the records and their TTL. */
  reconfigure(patch: Record<string, unknown>): void {
    assignKnobs(this, patch, ['zone', 'ttlS']);
  }

  /** The node a name resolves to, or undefined for a name the zone does not know. */
  target(name: string): string | undefined {
    return this.zone[name] ?? this.zone['*'];
  }

  /** The record for a name as it stands now, or undefined for a name the zone does not know. */
  answer(name: string): { address: string; ttlMs: number } | undefined {
    const address = this.shared.addresses.get(this.target(name) ?? '');
    return address === undefined ? undefined : { address, ttlMs: this.ttlS * 1000 };
  }

  route(request: Request): undefined {
    request.dns = this.answer(request.host ?? '');
    return undefined;
  }
}
