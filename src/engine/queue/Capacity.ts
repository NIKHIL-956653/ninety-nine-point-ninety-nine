import { TICKS_PER_SECOND, perTick } from '../core/Tick';

/** Node capacity math (blueprint 2.1): nominal rate C, utilization ρ, the degradation curve, and the per-tick work budget. */

export interface DegradationCurve {
  /** ρ at which contention starts to cost capacity (ρ_k). */
  readonly knee: number;
  /** Strength of the penalty past the knee (κ). 0 disables degradation. */
  readonly kappa: number;
}

export const DEFAULT_CURVE: DegradationCurve = { knee: 0.8, kappa: 0.5 };

/** EWMA smoothing factor for ρ, applied once per tick. */
export const RHO_ALPHA = 0.1;

/** C = W · 1000 / S, in requests per second. */
export const nominalCapacity = (workers: number, serviceMs: number): number => (workers * 1000) / serviceMs;

/**
 * C_eff = C / (1 + κ · ((min(ρ, 1) − ρ_k) / (1 − ρ_k))²), zero penalty below the knee.
 * ρ is capped at 1 here, so overload costs at most C / (1 + κ): two-thirds of C with the defaults.
 */
export function effectiveCapacity(nominal: number, rho: number, curve: DegradationCurve = DEFAULT_CURVE): number {
  const over = Math.max(0, Math.min(1, rho) - curve.knee) / (1 - curve.knee);
  return nominal / (1 + curve.kappa * over * over);
}

export class Capacity {
  private rhoEwma = 0;
  /** Offered load per tick over the last second. Stage one of ρ: a 3 RPS trickle reads as 3 RPS, not 0, 0, 20, 0. */
  private readonly recent = new Float64Array(TICKS_PER_SECOND);
  private cursor = 0;

  constructor(
    /** Worker threads (W). Mutable: tier changes apply live. */
    public workers: number,
    /** Service time per request in ms (S). Mutable: Optimize Code and serviceDegrade change it. */
    public serviceMs: number,
    public curve: DegradationCurve = DEFAULT_CURVE,
  ) {
    if (!(workers > 0) || !(serviceMs > 0)) {
      throw new RangeError(`Capacity needs workers > 0 and serviceMs > 0 (got ${workers}, ${serviceMs})`);
    }
    if (!(curve.knee >= 0 && curve.knee < 1) || !(curve.kappa >= 0)) {
      throw new RangeError(`Degradation curve needs 0 <= knee < 1 and kappa >= 0`);
    }
  }

  /** C, requests per second. */
  get nominal(): number { return nominalCapacity(this.workers, this.serviceMs); }
  /** ρ: smoothed arrival rate over nominal capacity. Exceeds 1 under overload. */
  get rho(): number { return this.rhoEwma; }
  /** C_eff, requests per second, after the degradation curve. */
  get effective(): number { return effectiveCapacity(this.nominal, this.rhoEwma, this.curve); }

  /** Feeds one tick's offered load (work units, admitted or not) into ρ. Call exactly once per tick, before budget(). */
  observe(offered: number): void {
    this.recent[this.cursor] = offered;
    this.cursor = (this.cursor + 1) % this.recent.length;
    let lambda = 0; // the last second's arrivals are the per-second rate
    for (const tick of this.recent) lambda += tick;
    this.rhoEwma = RHO_ALPHA * (lambda / this.nominal) + (1 - RHO_ALPHA) * this.rhoEwma; // stage two
  }

  /** B = C_eff · Δt: work units this node can serve in one tick. */
  budget(): number {
    return perTick(this.effective);
  }

  /** Clears ρ, as after a restart with an empty queue. */
  reset(): void {
    this.rhoEwma = 0;
    this.recent.fill(0);
  }
}
