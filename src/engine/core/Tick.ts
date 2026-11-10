/**
 * The fixed-step clock (blueprint 2.1). 20 ticks per sim-second.
 * All rates in the engine are per second; per-tick quantities go through perTick().
 */
export const TICK_MS = 50;
export const TICKS_PER_SECOND = 1000 / TICK_MS;
/** Δt in seconds. */
export const DT = TICK_MS / 1000;

export const ticksToMs = (ticks: number): number => ticks * TICK_MS;
export const ticksToSeconds = (ticks: number): number => ticks / TICKS_PER_SECOND;
/** Smallest whole number of ticks that covers `ms`. */
export const msToTicks = (ms: number): number => Math.ceil(ms / TICK_MS);
export const secondsToTicks = (seconds: number): number => Math.round(seconds * TICKS_PER_SECOND);

/** A per-second rate as a per-tick quantity. Divides (exact for whole rates) rather than multiplying by 0.05. */
export const perTick = (ratePerSecond: number): number => ratePerSecond / TICKS_PER_SECOND;

/** Renderer blend factor between the last two ticks, clamped to [0, 1]. */
export const tickAlpha = (nowMs: number, lastTickMs: number): number =>
  Math.min(1, Math.max(0, (nowMs - lastTickMs) / TICK_MS));

/**
 * Turns a rate into whole events per tick. The fractional remainder carries
 * over, so no request is ever lost to rounding: 3 RPS yields exactly 3 per second.
 */
export class RateAccumulator {
  private carry = 0;

  take(ratePerSecond: number): number {
    this.carry += perTick(ratePerSecond);
    const whole = Math.floor(this.carry);
    this.carry -= whole;
    return whole;
  }

  reset(): void {
    this.carry = 0;
  }
}
