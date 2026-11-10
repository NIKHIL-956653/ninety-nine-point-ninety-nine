import { TICK_MS } from '../engine/core/Tick';
import type { Speed } from './EventBus';

/**
 * The fixed-step loop (blueprint 2.1). The engine advances in whole 50 ms ticks; the screen redraws
 * every animation frame, however long the gap. One sim-second is one real second at 1x.
 */

/** A frame longer than this is treated as a stall (a background tab), not as time to catch up on. */
const MAX_FRAME_MS = 250;
/** At most this many ticks per frame, so a slow machine degrades to slow motion instead of freezing. */
const MAX_TICKS_PER_FRAME = 12;

export interface LoopHooks {
  /** Advance the simulation by one tick. */
  tick(): void;
  /** Draw a frame. `visualDtMs` is how far the visual clock moved: real time x speed, zero while paused. */
  render(visualDtMs: number): void;
}

export interface Clock {
  now(): number;
  request(callback: (time: number) => void): number;
  cancel(handle: number): void;
}

const browserClock: Clock = {
  now: () => performance.now(),
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

export class GameLoop {
  speed: Speed = 1;
  /** While paused, frames still render but no ticks run. */
  paused = true;
  /** While false the engine is not stepped at all (the build phase), but frames still render. */
  ticking = false;
  private accumulator = 0;
  private last = 0;
  private handle: number | undefined;

  constructor(private readonly hooks: LoopHooks, private readonly clock: Clock = browserClock) {}

  start(): void {
    if (this.handle !== undefined) return;
    this.last = this.clock.now();
    this.handle = this.clock.request(this.frame);
  }

  stop(): void {
    if (this.handle !== undefined) this.clock.cancel(this.handle);
    this.handle = undefined;
  }

  /** Drops any partly accumulated tick, as when a new run begins. */
  reset(): void {
    this.accumulator = 0;
  }

  private readonly frame = (time: number): void => {
    const elapsed = Math.min(MAX_FRAME_MS, Math.max(0, time - this.last));
    this.last = time;
    const visualDt = this.paused ? 0 : elapsed * this.speed;
    if (this.ticking) {
      this.accumulator += visualDt;
      for (let ran = 0; this.accumulator >= TICK_MS && this.ticking && !this.paused; ran++) {
        if (ran === MAX_TICKS_PER_FRAME) {
          this.accumulator = 0;
          break;
        }
        this.accumulator -= TICK_MS;
        this.hooks.tick();
      }
    }
    this.hooks.render(visualDt);
    this.handle = this.clock.request(this.frame);
  };
}
