import { ticksToSeconds } from '../core/Tick';

/**
 * Cloud budget economics (blueprint 2.6). The SLA is judged on the bill: the time-weighted
 * average of what the board costs per month, so scaling up for a spike and back down is
 * cheaper than staying big. Egress, messages and short-lived instances add to it.
 */

export const EGRESS_PER_GB = 0.09;
export const PER_MILLION_MESSAGES = 0.4;
/** Minimum billing: an instance removed sooner still pays for this long. Punishes autoscale flapping. */
export const MIN_BILLED_S = 60;

export class Cost {
  /** Σ over elapsed ticks of that tick's run-rate. */
  private accrued = 0;
  private ticks = 0;
  private lastRunRate = 0;
  private egressBytes = 0;
  private messages = 0;
  /** $/month × seconds owed by instances that were removed before the minimum. */
  private shortfall = 0;
  private readonly startedAt = new Map<string, number>();

  /** An instance comes onto the board. */
  start(id: string, tick: number): void {
    this.startedAt.set(id, tick);
  }

  /** An instance leaves the board. If it lived less than the minimum, the rest of that minute is still billed. */
  stop(id: string, monthlyCost: number, tick: number): void {
    const started = this.startedAt.get(id);
    if (started === undefined) return;
    this.startedAt.delete(id);
    this.shortfall += Math.max(0, MIN_BILLED_S - ticksToSeconds(tick - started)) * monthlyCost;
  }

  /** Call once per tick with the sum of every node's monthly cost right now. */
  accrue(runRate: number): void {
    this.accrued += runRate;
    this.ticks++;
    this.lastRunRate = runRate;
  }

  addEgress(bytes: number): void {
    this.egressBytes += bytes;
  }

  addMessages(count: number): void {
    this.messages += count;
  }

  /** What the board costs right now, in $ per month. The burn meter's headline number. */
  get runRate(): number {
    return this.lastRunRate;
  }

  /** The bill so far, in $ per month: average run-rate, plus egress, messages and minimum-billing shortfalls. */
  get bill(): number {
    if (this.ticks === 0) return 0;
    const average = this.accrued / this.ticks;
    const egress = (EGRESS_PER_GB * this.egressBytes) / 1e9;
    const messaging = (PER_MILLION_MESSAGES * this.messages) / 1e6;
    return average + egress + messaging + this.shortfall / ticksToSeconds(this.ticks);
  }
}
