import { type Request, Status } from '../core/Request';
import type { Rng } from '../core/Rng';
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
