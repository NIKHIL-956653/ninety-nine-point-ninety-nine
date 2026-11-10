/**
 * Node stress, made physical (blueprint 3.4): a card pulses above 70% utilization, shakes and
 * blooms red above 85%, throws embers above 95%, and when it dies a grey wave rolls downstream.
 * Pure math over (utilization, time): the node layer draws what this returns.
 */

export const PULSE_FROM = 0.7;
export const SHAKE_FROM = 0.85;
export const FIRE_FROM = 0.95;
/** Speed of the grey wave that follows a death, in world units per second. */
export const DEATH_WAVE_SPEED = 400;
const PULSE_HZ = 1.6;
const SHAKE_HZ = 40;
/** How fast the drawn utilization chases the real one: about a fifth of a second. */
const EASE_PER_MS = 0.006;

export interface Stress {
  /** Utilization as drawn: eased toward the engine's value so rings glide instead of jumping every tick. */
  load: number;
  /** Multiply the card's size by this. */
  scale: number;
  /** Offset the card by this many world units. */
  dx: number;
  /** 0..1 strength of the red glow behind the card. */
  bloom: number;
  /** Embers to launch this frame. */
  embers: number;
}

interface NodeState {
  load: number;
  emberDebt: number;
  diedAt: number | undefined;
}

export class HealthFx {
  /** Reduced-motion mode: no pulse, no shake. Colour and bloom still carry the state. */
  reducedMotion = false;
  private readonly states = new Map<string, NodeState>();

  /**
   * Advances one node by `dtMs` of visual time and returns how to draw it.
   * `rho` is the engine's utilization; `alive` false starts (or continues) its death.
   */
  update(id: string, rho: number, alive: boolean, nowMs: number, dtMs: number): Stress {
    const state = this.states.get(id) ?? { load: 0, emberDebt: 0, diedAt: undefined };
    this.states.set(id, state);
    state.diedAt = alive ? undefined : (state.diedAt ?? nowMs);
    const target = alive ? rho : 0;
    state.load += (target - state.load) * Math.min(1, dtMs * EASE_PER_MS);

    const load = state.load;
    const over = (from: number, span: number): number => Math.min(1, Math.max(0, (load - from) / span));
    const still = this.reducedMotion || !alive;
    const seconds = nowMs / 1000;
    const scale = still ? 1 : 1 + 0.04 * over(PULSE_FROM, 0.3) * Math.sin(seconds * PULSE_HZ * 2 * Math.PI);
    const dx = still ? 0 : 2 * over(SHAKE_FROM, 0.15) * Math.sin(seconds * SHAKE_HZ * 2 * Math.PI);

    // Up to 30 embers a second at full burn; the fraction carries over between frames.
    state.emberDebt += alive && !this.reducedMotion ? 30 * over(FIRE_FROM, 0.2) * (dtMs / 1000) : -state.emberDebt;
    const embers = Math.floor(state.emberDebt);
    state.emberDebt -= embers;
    return { load, scale, dx, bloom: alive ? over(SHAKE_FROM, 0.15) : 0, embers };
  }

  /** When this node died, in visual ms, or undefined while it lives. */
  diedAt(id: string): number | undefined {
    return this.states.get(id)?.diedAt;
  }

  /** How far the grey wave from a death has travelled by `nowMs`, in world units. */
  waveRadius(id: string, nowMs: number): number {
    const diedAt = this.diedAt(id);
    return diedAt === undefined ? 0 : ((nowMs - diedAt) / 1000) * DEATH_WAVE_SPEED;
  }

  /** Forgets nodes that have left the board. */
  retain(ids: ReadonlySet<string>): void {
    for (const id of this.states.keys()) if (!ids.has(id)) this.states.delete(id);
  }
}

/** Ring and bar colour for a utilization: green below 70%, amber to 85%, red above. */
export const stressColour = <T>(load: number, calm: T, hot: T, critical: T): T =>
  load > SHAKE_FROM ? critical : load >= PULSE_FROM ? hot : calm;
