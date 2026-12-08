import { type Request, Status } from '../core/Request';
import type { Rng } from '../core/Rng';
import { Copy, type Dataset } from '../data/Dataset';
import { S0_MS } from '../data/QueryCost';
import type { SchemaSpec } from '../data/Schema';
import { type SchemaPatch, SqlStore } from '../data/SqlStore';
import type { DegradationCurve } from '../queue/Capacity';
import type { Reconfigurable } from './Knobs';
import { type EventSink, NodeBase, type NodeConfig, type StepResult } from './NodeBase';
import { ROW_BYTES } from './RouteTable';

export { Dataset } from '../data/Dataset';
export type { SchemaPatch } from '../data/SqlStore';

/**
 * The SQL Database (blueprint 2.4): tiers, reads and writes sharing one disk, and from World 2 a
 * schema (SqlStore) that prices every query, bounces bad writes at the door, and runs deletes
 * that cascade, refuse, or lock the whole table.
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
export const SQL_BASE_MS = S0_MS;
/** Databases degrade harder past the knee than app servers (lock convoys, cache misses). */
export const SQL_CURVE: DegradationCurve = { knee: 0.8, kappa: 0.8 };
/** The legacy index switch (World 0): an index cuts read service time by 60%. */
export const INDEX_FACTOR = 0.4;
/** A result of this many rows costs one plain read; a full-table result of 50,000 rows costs ten (blueprint 1.5). */
export const ROWS_PER_READ = 5000;

const workersFor = (tier: SqlTier): number => (SQL_TIERS[tier].readRps * SQL_BASE_MS) / 1000;

export interface SqlDbConfig extends Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs'> {
  /** Default S. */
  tier?: SqlTier;
  /** The data this store holds. Stores naming the same dataset are meant to agree. */
  dataset?: string;
  indexed?: boolean;
  /** Tables, keys and constraints (World 2). Without one, every read costs one plain read. */
  schema?: SchemaSpec;
  /** Cascades run as a background job instead of inside the request. Default false. */
  asyncDelete?: boolean;
  /** Schema changes copy into a shadow table instead of locking. Default false. */
  onlineMigration?: boolean;
  /** Integrity counter a refused delete climbs. Default 'complianceViolations'. */
  refusedCounter?: string;
  /** Integrity counter a write with a field the table lacks climbs. Default 'rejectedWrites'. */
  rejectedCounter?: string;
}

export class SqlDbNode extends NodeBase implements Reconfigurable {
  tier: SqlTier;
  indexed: boolean;
  readonly store: SqlStore | undefined;
  private lockFactor = 1;
  private readonly copy: Copy | undefined;

  constructor(config: SqlDbConfig, sink?: EventSink, data?: Dataset) {
    const { tier = 'S', dataset, indexed = false, schema, asyncDelete = false, onlineMigration = false, refusedCounter, rejectedCounter, ...base } = config; // `dataset` is resolved by the factory into `data`
    super({ degradationCurve: SQL_CURVE, ...base, type: 'sql-db', workerThreads: workersFor(tier), baseLatencyMs: SQL_BASE_MS }, sink);
    this.tier = tier;
    this.indexed = indexed;
    const counters = { refused: refusedCounter ?? 'complianceViolations', rejected: rejectedCounter ?? 'rejectedWrites' };
    this.store = schema && new SqlStore(schema, asyncDelete, counters, (tick, level, code, fields) => this.emit(tick, level, code, fields));
    if (this.store) this.store.migration.online = onlineMigration;
    this.copy = data && new Copy(data);
  }

  get readRps(): number { return SQL_TIERS[this.tier].readRps / (this.indexed ? INDEX_FACTOR : 1); }
  get writeRps(): number { return SQL_TIERS[this.tier].writeRps; }
  /** A table lock is on: the padlock. */
  get locked(): boolean { return this.lockFactor === 0; }
  /** The table lock and the background job's share of the disk come off the top. */
  override get effectiveRPS(): number { return super.effectiveRPS * this.lockFactor; }

  /** A bigger machine at a new price. Applies live. */
  setTier(tier: SqlTier, monthlyCost: number): void {
    this.tier = tier;
    this.capacity.workers = workersFor(tier);
    this.monthlyCost = monthlyCost;
  }

  /** Live schema edits from the Schema panel. */
  reconfigure(patch: SchemaPatch & Record<string, unknown>): void {
    this.store?.patch(patch);
  }

  /** A full disk cannot take writes (500); a constraint bounces a bad write (400); a RESTRICT child refuses a delete (409). All at the door. */
  override accept(request: Request, nowMs: number): boolean {
    if (!this.alive) return false;
    const refusal = this.diskFull && request.kind === 'write' ? Status.ServerError : this.store?.refusal(request, nowMs);
    if (refusal === undefined) return super.accept(request, nowMs);
    request.complete(refusal, nowMs);
    return true;
  }

  /** One tick: the lock and the background job set the disk's share, tables grow, then what was served changes the data. */
  override step(tick: number, rng: Rng): StepResult {
    this.lockFactor = this.store?.factor(tick) ?? 1;
    const out = super.step(tick, rng);
    this.store?.commit(out, tick, rng);
    if (this.copy) {
      const { inconsistentReads, doubleSpends } = this.copy.commit(out.served);
      if (inconsistentReads > 0) this.emit(tick, 'error', 'INTEGRITY', { counter: 'inconsistentReads', count: inconsistentReads });
      if (doubleSpends > 0) this.emit(tick, 'error', 'INTEGRITY', { counter: 'doubleSpends', count: doubleSpends });
    }
    return out;
  }

  /**
   * One disk, two ceilings: ρ = λ_r / C_r + λ_w / C_w. Capacity is counted in plain reads, so a
   * write costs C_r / C_w of them (more per index it must update), and a read costs its plan:
   * hops are cheap, sweeps are N rows long, and a result of many rows pays for every thousand.
   */
  protected override work(request: Request): number {
    const writeCost = SQL_TIERS[this.tier].readRps / this.writeRps;
    const planned = this.store?.work(request, writeCost);
    if (planned !== undefined) return planned;
    if (request.kind === 'write') return request.weight * writeCost;
    const rows = Math.max(1, request.responseBytes / ROW_BYTES / ROWS_PER_READ);
    return request.weight * Math.max(1, request.mix?.dbReads ?? 1) * rows * (this.indexed ? INDEX_FACTOR : 1);
  }
}
