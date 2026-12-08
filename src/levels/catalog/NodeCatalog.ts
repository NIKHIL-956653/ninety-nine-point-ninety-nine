import type { AppServerConfig, AppTier } from '../../engine/nodes/AppServerNode';
import type { ClientConfig } from '../../engine/nodes/ClientNode';
import type { AuthoritativeConfig, ResolverConfig } from '../../engine/nodes/DnsNodes';
import type { SinkConfig, SinkKind } from '../../engine/nodes/ExternalNodes';
import type { AuthGateConfig } from '../../engine/nodes/GateNodes';
import type { KeyRange, LoadBalancerConfig } from '../../engine/nodes/LoadBalancerNode';
import type { ColumnarConfig, DocumentDbConfig } from '../../engine/nodes/NoSqlNodes';
import type { SqlDbConfig, SqlTier } from '../../engine/nodes/SqlDbNode';
import type { LinkSpec, NodeSpec, NodeType } from '../schema/LevelSpec';
import { FREE, PRICES } from './Prices';

/** The node catalog: one builder per node type, with its default knobs and its price. Levels and the Toolbox both build boards from these. */

/** Introductory nodes keep their nominal rate under overload, so World 0's arithmetic is exactly lambda - C. */
export const STEADY = { knee: 0.8, kappa: 0 } as const;
/** One failed request in ten thousand per node: low enough that a three-hop path still fits a 99.9% target. */
export const BASE_ERROR_RATE = 0.0001;

type At = readonly [x: number, y: number];
type Without<T> = Partial<Omit<T, 'id'>>;
const placed = (id: string, [x, y]: At, label?: string): { id: string; x: number; y: number; label?: string } => ({ id, x, y, ...(label !== undefined && { label }) });
const common = { errorRate: BASE_ERROR_RATE, degradationCurve: STEADY };

export const client = (id: string, at: At, config: Without<ClientConfig> = {}, label?: string): NodeSpec => ({ ...placed(id, at, label), type: 'client', config });

export const appServer = (id: string, at: At, tier: AppTier, config: Without<AppServerConfig> = {}, label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'app-server',
  config: { ...common, tier, monthlyCost: PRICES.appServer[tier], ...config },
});

export const sqlDb = (id: string, at: At, tier: SqlTier, config: Without<SqlDbConfig> = {}, label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'sql-db',
  config: { ...common, tier, monthlyCost: PRICES.sqlDb[tier], ...config },
});

export const documentDb = (id: string, at: At, config: Without<DocumentDbConfig> = {}, label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'document-db',
  config: { ...common, monthlyCost: PRICES.documentDb, ...config },
});

export const keyValue = (id: string, at: At, label?: string): NodeSpec => ({ ...placed(id, at, label), type: 'key-value', config: { ...common, monthlyCost: PRICES.keyValue } });
export const graphDb = (id: string, at: At, label?: string): NodeSpec => ({ ...placed(id, at, label), type: 'graph-db', config: { ...common, monthlyCost: PRICES.graphDb } });
export const columnar = (id: string, at: At, config: Without<ColumnarConfig> = {}, label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'columnar',
  config: { ...common, monthlyCost: PRICES.columnar, ...config },
});

export const loadBalancer = (id: string, at: At, config: Without<LoadBalancerConfig> = {}, label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'load-balancer',
  config: { monthlyCost: PRICES.loadBalancer, ...config },
});

export const staticRouter = (id: string, at: At, ranges: KeyRange[], label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'static-router',
  config: { monthlyCost: PRICES.staticRouter, ranges },
});

export const gpuWorker = (id: string, at: At, label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'gpu-worker',
  config: { ...common, monthlyCost: PRICES.gpuWorker },
});

export const authGate = (id: string, at: At, config: Without<AuthGateConfig> = {}, label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'auth-gate',
  config: { monthlyCost: PRICES.authGate, ...config },
});

/** The DNS set (World 1), all free: a recursive resolver and the three servers it walks. */
export const resolver = (id: string, at: At, config: Without<ResolverConfig> = {}, label = 'Resolver'): NodeSpec => ({
  ...placed(id, at, label),
  type: 'dns-resolver',
  config: { monthlyCost: FREE, ...config },
});
export const dnsServer = (id: string, at: At, type: 'dns-root' | 'dns-tld', label?: string): NodeSpec => ({
  ...placed(id, at, label ?? (type === 'dns-root' ? 'Root ×13' : '.com TLD')),
  type,
  config: { monthlyCost: FREE },
});
export const authoritative = (id: string, at: At, zone: AuthoritativeConfig['zone'], ttlS: number, label = 'Zone'): NodeSpec => ({
  ...placed(id, at, label),
  type: 'dns-auth',
  config: { monthlyCost: FREE, zone, ttlS },
});

/** A sink outside the system that sees traffic through a tap: a log, a sniffer, a scanner. */
export const sink = (id: string, at: At, kind: SinkKind, config: Partial<Omit<SinkConfig, 'id' | 'kind'>> = {}, label?: string): NodeSpec => ({
  ...placed(id, at, label),
  type: 'sink',
  config: { kind, ...config },
});

/** An attacker: a Traffic Source that only sends bots, built from what the sinks feeding it steal. */
export const attacker = (id: string, at: At, config: NonNullable<ClientConfig['attacker']>, label = 'Attacker'): NodeSpec => ({
  ...placed(id, at, label),
  type: 'client',
  config: { attacker: config },
});

export const wire = (from: string, to: string, extra: Omit<LinkSpec, 'from' | 'to'> = {}): LinkSpec => ({ from, to, ...extra });
/** A tap: the sink at `to` sees what passes through `from`. Carries no traffic. */
export const tap = (from: string, to: string): LinkSpec => ({ from, to, tap: true });

/** What the Toolbox shows for each placeable node type, and how it builds a fresh one. */
export interface CatalogEntry {
  name: string;
  /** Price tag on the Toolbox card. */
  price: string;
  make(id: string, at: At): NodeSpec;
}

export const CATALOG: Partial<Record<NodeType, CatalogEntry>> = {
  'app-server': { name: 'App Server', price: `from $${PRICES.appServer.S}`, make: (id, at) => appServer(id, at, 'S') },
  'sql-db': { name: 'SQL Database', price: `from $${PRICES.sqlDb.S}`, make: (id, at) => sqlDb(id, at, 'S') },
  'document-db': { name: 'Document DB', price: `$${PRICES.documentDb}`, make: (id, at) => documentDb(id, at) },
  'key-value': { name: 'Key-Value Store', price: `$${PRICES.keyValue}`, make: (id, at) => keyValue(id, at) },
  columnar: { name: 'Columnar Store', price: `$${PRICES.columnar}`, make: (id, at) => columnar(id, at) },
  'graph-db': { name: 'Graph DB', price: `$${PRICES.graphDb}`, make: (id, at) => graphDb(id, at) },
  'load-balancer': { name: 'Load Balancer', price: `$${PRICES.loadBalancer}`, make: (id, at) => loadBalancer(id, at) },
  'gpu-worker': { name: 'GPU Worker', price: `$${PRICES.gpuWorker}`, make: (id, at) => gpuWorker(id, at) },
  'auth-gate': { name: 'Auth Gate', price: `$${PRICES.authGate}`, make: (id, at) => authGate(id, at) },
  'static-router': { name: 'Static Router', price: 'free', make: (id, at) => staticRouter(id, at, []) },
};
