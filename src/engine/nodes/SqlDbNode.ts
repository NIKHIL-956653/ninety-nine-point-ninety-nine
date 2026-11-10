import { type Request, Status } from '../core/Request';
import type { Rng } from '../core/Rng';
import type { DegradationCurve } from '../queue/Capacity';
import { type EventSink, NodeBase, type NodeConfig, type StepResult } from './NodeBase';
import { ROW_BYTES } from './RouteTable';

/**
 * The SQL Database, minimal form (blueprint 2.4): tiers, reads and writes sharing one disk, an
 * index, and versioned data so divergence is measured, not guessed. Schema, query cost, locks and
 * constraints join it in Phase 5.
 */

/** Read and write ceilings per tier, in requests per second. */
export const SQL_TIERS = {
  S: { readRps: 500, writeRps: 150 },
  M: { readRps: 1000, writeRps: 300 },
  L: { readRps: 2000, writeRps: 600 },
  XL: { readRps: 4000, writeRps: 1200 },
} as const;
export type SqlTier = keyof typeof SQL_TIERS;

/** s_0: the base cost of any query. One worker at 2 ms is 500 reads per second. */
export const SQL_BASE_MS = 2;
/** Databases degrade harder past the knee than app servers (lock convoys, cache misses). */
export const SQL_CURVE: DegradationCurve = { knee: 0.8, kappa: 0.8 };
/** An index cuts read service time by 60%. */
export const INDEX_FACTOR = 0.4;
/** A result of this many rows costs one plain read; a full-table result of 50,000 rows costs ten (blueprint 1.5, 2.4). */
export const ROWS_PER_READ = 5000;

const workersFor = (tier: SqlTier): number => (SQL_TIERS[tier].readRps * SQL_BASE_MS) / 1000;

/**
 * One logical dataset, however many stores hold a copy. `latest[k]` is the newest committed
 * version of key k anywhere; a store that has not seen it is stale for that key.
 */
export class Dataset {
  readonly latest: Uint32Array;
  constructor(readonly keys = 10_000) {
    this.latest = new Uint32Array(keys);
  }
}

export interface SqlDbConfig extends Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs'> {
  /** Default S. */
  tier?: SqlTier;
  /** The data this store holds. Stores naming the same dataset are meant to agree. */
  dataset?: string;
  indexed?: boolean;
}

export class SqlDbNode extends NodeBase {
  tier: SqlTier;
  indexed: boolean;
  /** The version of each key this store has. */
  private readonly versions: Uint32Array | undefined;

  constructor(config: SqlDbConfig, sink?: EventSink, private readonly data?: Dataset) {
    const { tier = 'S', dataset, indexed = false, ...base } = config; // `dataset` is resolved by the factory into `data`
    super({ degradationCurve: SQL_CURVE, ...base, type: 'sql-db', workerThreads: workersFor(tier), baseLatencyMs: SQL_BASE_MS }, sink);
    this.tier = tier;
    this.indexed = indexed;
    this.versions = data && new Uint32Array(data.keys);
  }

  get readRps(): number {
    return SQL_TIERS[this.tier].readRps / (this.indexed ? INDEX_FACTOR : 1);
  }

  get writeRps(): number {
    return SQL_TIERS[this.tier].writeRps;
  }

  /** A bigger machine at a new price. Applies live. */
  setTier(tier: SqlTier, monthlyCost: number): void {
    this.tier = tier;
    this.capacity.workers = workersFor(tier);
    this.monthlyCost = monthlyCost;
  }

  /** A full disk cannot take writes: they fail with 500 at the door. Reads carry on. */
  override accept(request: Request, nowMs: number): boolean {
    if (!this.alive || !this.diskFull || request.kind !== 'write') return super.accept(request, nowMs);
    request.complete(Status.ServerError, nowMs);
    return true;
  }

  /** Commits what this tick served, and reports any request that acted on data another store had already changed. */
  override step(tick: number, rng: Rng): StepResult {
    const out = super.step(tick, rng);
    const { data, versions } = this;
    if (!data || !versions) return out;
    let [inconsistentReads, doubleSpends] = [0, 0];
    for (const { request } of out.served) {
      const key = ((request.key ?? 1) - 1) % data.keys;
      const behind = (versions[key] ?? 0) < (data.latest[key] ?? 0);
      if (request.kind !== 'write') inconsistentReads += behind ? request.weight : 0;
      else {
        doubleSpends += behind ? request.weight : 0; // a withdrawal against a balance that is already out of date
        versions[key] = data.latest[key] = (data.latest[key] ?? 0) + 1;
      }
    }
    if (inconsistentReads > 0) this.emit(tick, 'error', 'INTEGRITY', { counter: 'inconsistentReads', count: inconsistentReads });
    if (doubleSpends > 0) this.emit(tick, 'error', 'INTEGRITY', { counter: 'doubleSpends', count: doubleSpends });
    return out;
  }

  /**
   * One disk, two ceilings: ρ = λ_r / C_r + λ_w / C_w. Capacity is counted in unindexed reads, so
   * a write costs C_r / C_w of them, an indexed read 0.4, a handler that reads twice pays twice,
   * and a result of many rows pays for every thousand of them.
   */
  protected override work(request: Request): number {
    if (request.kind === 'write') return (request.weight * SQL_TIERS[this.tier].readRps) / this.writeRps;
    const rows = Math.max(1, request.responseBytes / ROW_BYTES / ROWS_PER_READ);
    return request.weight * Math.max(1, request.mix?.dbReads ?? 1) * rows * (this.indexed ? INDEX_FACTOR : 1);
  }
}
