import { type Request, Status } from '../core/Request';
import type { Rng } from '../core/Rng';
import { type Reconfigurable, assignKnobs } from './Knobs';
import { SQL_CURVE } from './SqlDbNode';
import { type EventSink, NodeBase, type NodeConfig, type StepResult } from './NodeBase';

/**
 * The NoSQL stores (blueprint, World 3). Each is fast for one access pattern and honest about
 * the one thing it gives up. The Document DB: a self-contained document is one lookup, however
 * many tables it would have been; writes cost the same; there are no multi-document transactions,
 * so a write that needed one (a payment) can land twice when two of them overlap on a key.
 */

/** One lookup, 2 ms, 3,000 a second. */
export const DOCUMENT_BASE_MS = 2;
export const DOCUMENT_RPS = 3000;
/**
 * Without a transaction a payment is read, decided in the app, and written back: two writes to the same
 * key inside that window both apply. The chance is the write rate times the window times the share of
 * traffic the hottest keys hold (Σ share² under Zipf with 10,000 keys).
 */
export const HOT_KEY_SHARE = 0.017;
export const TXN_WINDOW_MS = 30;
/** Integrity counter a transactional write without a transaction climbs. */
export const TXN_VIOLATIONS = 'doubleCharges';

export interface DocumentDbConfig extends Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs'> {
  /** Integrity counter for transactional writes landed without a transaction. Default 'doubleCharges'. */
  txnCounter?: string;
}

export class DocumentDbNode extends NodeBase {
  private readonly txnCounter: string;
  /** Transactional writes a second, smoothed: what a new one may collide with. */
  private txnRate = 0;
  private txnThisTick = 0;

  constructor(config: DocumentDbConfig, sink?: EventSink) {
    const { txnCounter, ...base } = config;
    super({ degradationCurve: SQL_CURVE, ...base, type: 'document-db', workerThreads: (DOCUMENT_RPS * DOCUMENT_BASE_MS) / 1000, baseLatencyMs: DOCUMENT_BASE_MS }, sink);
    this.txnCounter = txnCounter ?? TXN_VIOLATIONS;
  }

  override accept(request: Request, nowMs: number): boolean {
    if (this.alive && this.diskFull && request.kind === 'write') {
      request.complete(Status.ServerError, nowMs);
      return true;
    }
    if (request.mix?.transactional && request.kind === 'write') this.txnThisTick += request.weight;
    return super.accept(request, nowMs);
  }

  /** A read-modify-write that overlaps another on the same key, with no transaction to serialize them, applies twice. */
  override step(tick: number, rng: Rng): StepResult {
    this.txnRate = this.txnRate * 0.9 + this.txnThisTick * 20 * 0.1; // per second, EWMA over ticks
    this.txnThisTick = 0;
    const out = super.step(tick, rng);
    let doubled = 0;
    const overlap = Math.min(1, (this.txnRate * TXN_WINDOW_MS * HOT_KEY_SHARE) / 1000);
    for (const { request } of out.served) {
      if (request.mix?.transactional && request.kind === 'write') doubled += rng.round(request.weight * overlap);
    }
    if (doubled > 0) this.emit(tick, 'error', 'INTEGRITY', { counter: this.txnCounter, count: doubled });
    return out;
  }

  /** Every document is one lookup; every write is one document. */
  protected override work(request: Request): number {
    return request.weight;
  }
}

/** The Key-Value Store: sessions, counters, dedupe keys. One hop to one value, 1 ms, 50,000 a second. */
export const KV_BASE_MS = 1;
export const KV_RPS = 50_000;

export class KeyValueNode extends NodeBase {
  constructor(config: Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs'>, sink?: EventSink) {
    super({ degradationCurve: SQL_CURVE, ...config, type: 'key-value', workerThreads: (KV_RPS * KV_BASE_MS) / 1000, baseLatencyMs: KV_BASE_MS }, sink);
  }
  protected override work(request: Request): number {
    return request.weight;
  }
}

/**
 * The Columnar Store: an aggregate reads one column, so a query over ten million rows costs
 * fifty plain reads, not ten million; a single-row write is the expensive thing (every column is
 * its own file) unless the Batch Loader groups them.
 */
export const COLUMNAR_BASE_MS = 2;
export const COLUMNAR_RPS = 2000;
/** Rows one plain read's worth of aggregate covers. */
export const COLUMNAR_ROWS_PER_READ = 200_000;
/** A single-row write costs this many reads (the write ceiling is 100 a second); batched, a tenth. */
export const COLUMNAR_WRITE_COST = 20;
export const COLUMNAR_BATCH_COST = 2;

export interface ColumnarConfig extends Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs'> {
  /** Writes are grouped and loaded in batches. Default false. */
  batchLoader?: boolean;
}

export class ColumnarNode extends NodeBase implements Reconfigurable {
  batchLoader: boolean;
  constructor(config: ColumnarConfig, sink?: EventSink) {
    const { batchLoader = false, ...base } = config;
    super({ degradationCurve: SQL_CURVE, ...base, type: 'columnar', workerThreads: (COLUMNAR_RPS * COLUMNAR_BASE_MS) / 1000, baseLatencyMs: COLUMNAR_BASE_MS }, sink);
    this.batchLoader = batchLoader;
  }
  reconfigure(patch: Record<string, unknown>): void {
    assignKnobs(this, patch, ['batchLoader']);
  }
  protected override work(request: Request): number {
    if (request.kind === 'write') return request.weight * (this.batchLoader ? COLUMNAR_BATCH_COST : COLUMNAR_WRITE_COST);
    return request.weight * Math.max(1, (request.mix?.scanRows ?? 0) / COLUMNAR_ROWS_PER_READ);
  }
}

/** The Graph DB: 1 ms per edge hop. A traversal of depth d over fan-out f visits 1 + f + f² + … edges. */
export const GRAPH_HOP_MS = 1;
export const GRAPH_WORKERS = 8;
export const GRAPH_FANOUT = 5;

export class GraphDbNode extends NodeBase {
  constructor(config: Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs'>, sink?: EventSink) {
    super({ degradationCurve: SQL_CURVE, ...config, type: 'graph-db', workerThreads: GRAPH_WORKERS, baseLatencyMs: GRAPH_HOP_MS }, sink);
  }
  protected override work(request: Request): number {
    return request.weight * edgesVisited(request.mix?.depth ?? 1, request.mix?.fanout ?? GRAPH_FANOUT);
  }
}

export function edgesVisited(depth: number, fanout: number): number {
  let edges = 0;
  for (let level = 0; level < Math.max(1, depth); level++) edges += fanout ** level;
  return edges;
}
