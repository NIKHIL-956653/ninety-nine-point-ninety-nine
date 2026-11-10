import type { SlaLine, SlaSpec } from '../../levels/schema/SlaSpec';
import type { Request } from '../core/Request';
import { secondsToTicks } from '../core/Tick';
import { Histogram } from '../queue/Histogram';
import type { Cost } from './Cost';
import type { Telemetry } from './Telemetry';

/** Hard SLA scoring (blueprint, "Hard SLA scoring"): pass or fail on four lines, the error budget, the stars, and Meltdown. */

/** The second star: pass at or under this share of the budget. */
export const BUDGET_STAR_SHARE = 0.8;
/** The third star: every window of this length stays inside the latency and availability targets. */
export const STAR_WINDOW_TICKS = secondsToTicks(10);
/** Meltdown: availability over the last 5 seconds stays under this for this long. */
export const MELTDOWN_BELOW = 0.5;
export const MELTDOWN_TICKS = secondsToTicks(15);

export interface Verdict {
  pass: boolean;
  /** 0 on a fail. Otherwise 1 for the pass, +1 at <= 80% of budget, +1 for a clean, unpaused run. */
  stars: 0 | 1 | 2 | 3;
  /** The SLA lines this run broke. */
  failed: SlaLine[];
  /** The run ended early in a Meltdown, at this tick. */
  meltdownTick: number | undefined;
  /** The level-wide figures each line was judged on. */
  latencyMs: number;
  availability: number;
  bill: number;
  /** Failures still allowed before the availability line breaks, in request units. Negative once it has. */
  errorBudgetLeft: number;
  /** 10-second windows that left the latency or availability target. */
  breachedWindows: number;
}

export class Sla {
  meltdownTick: number | undefined;
  /** The first tick of every closed 10-second window that left the latency or availability target. The timeline paints these red. */
  readonly breaches: number[] = [];
  private lowTicks = 0;
  /** The 10-second window now open. */
  private readonly windowLatency = new Histogram();
  private windowTotal = 0;
  private windowFailed = 0;

  constructor(private readonly spec: SlaSpec, private readonly telemetry: Telemetry, private readonly cost: Cost) {}

  /** Records a request that has just reached its final status. */
  record(request: Request): void {
    this.windowTotal += request.weight;
    if (this.telemetry.failure(request)) this.windowFailed += request.weight;
    else if (request.latencyMs !== undefined) this.windowLatency.add(request.latencyMs, request.weight);
  }

  /** Call once per tick, after Telemetry.endTick: closes 10-second windows and watches for Meltdown. */
  endTick(tick: number): void {
    if ((tick + 1) % STAR_WINDOW_TICKS === 0) {
      if (this.windowBreached()) this.breaches.push(tick + 1 - STAR_WINDOW_TICKS);
      this.windowLatency.clear();
      this.windowTotal = this.windowFailed = 0;
    }
    this.lowTicks = this.telemetry.recentAvailability < MELTDOWN_BELOW ? this.lowTicks + 1 : 0;
    if (this.lowTicks >= MELTDOWN_TICKS) this.meltdownTick ??= tick;
  }

  /** (1 - target) x requests so far, minus the failures so far: what the error budget bar shows draining. */
  get errorBudgetLeft(): number {
    return (1 - this.spec.availability) * this.telemetry.terminal - this.telemetry.failed;
  }

  /** The verdict as things stand. `paused`: the player paused during the run, which forfeits the third star. */
  verdict(paused = false): Verdict {
    const { latency, availability, budget, integrity = {} } = this.spec;
    const latencyMs = this.telemetry.latency.percentile(latency.percentile);
    const bill = this.cost.bill;
    const failed: SlaLine[] = [];
    if (latencyMs > latency.maxMs) failed.push('latency');
    if (this.telemetry.availability < availability || this.meltdownTick !== undefined) failed.push('availability');
    if (bill > budget) failed.push('budget');
    if (Object.entries(integrity).some(([name, limit]) => (this.telemetry.counters.get(name) ?? 0) > limit)) failed.push('integrity');

    const pass = failed.length === 0;
    const breachedWindows = this.breaches.length + (this.windowBreached() ? 1 : 0);
    const bonus = (bill <= BUDGET_STAR_SHARE * budget ? 1 : 0) + (breachedWindows === 0 && !paused ? 1 : 0);
    return {
      pass,
      stars: pass ? ((1 + bonus) as 1 | 2 | 3) : 0,
      failed,
      meltdownTick: this.meltdownTick,
      latencyMs,
      availability: this.telemetry.availability,
      bill,
      errorBudgetLeft: this.errorBudgetLeft,
      breachedWindows,
    };
  }

  /** The open window is outside the latency or availability target. A window with no traffic is inside both. */
  private windowBreached(): boolean {
    if (this.windowTotal <= 0) return false;
    const slow = this.windowLatency.percentile(this.spec.latency.percentile) > this.spec.latency.maxMs;
    return slow || 1 - this.windowFailed / this.windowTotal < this.spec.availability;
  }
}
