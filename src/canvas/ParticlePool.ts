/**
 * A fixed pool of particles in typed arrays (blueprint 3.2): no allocation while the game runs.
 * A particle either travels a wire or flies free (sparks, skulls, embers). Times are visual
 * milliseconds: the clock that pauses with the game and speeds up with fast-forward.
 */

export const POOL_SIZE = 6000;

/** What a slot holds. */
export const FREE = 0;
export const ON_WIRE = 1;
export const FLYING = 2;

export interface Look {
  /** SpriteAtlas id. */
  sprite: number;
  /** CSS pixels. */
  radius: number;
  alpha: number;
}

export class ParticlePool {
  readonly mode = new Uint8Array(POOL_SIZE);
  readonly sprite = new Uint16Array(POOL_SIZE);
  readonly radius = new Float32Array(POOL_SIZE);
  readonly alpha = new Float32Array(POOL_SIZE);
  /** When it appears and how long it lives. Before `start` it is scheduled but not drawn. */
  readonly start = new Float64Array(POOL_SIZE);
  readonly duration = new Float32Array(POOL_SIZE);
  /** ON_WIRE: which wire, and whether it runs from the far end (a response). */
  readonly wire = new Int32Array(POOL_SIZE);
  readonly reverse = new Uint8Array(POOL_SIZE);
  /** FLYING: world position at `start`, velocity in world units per second, and downward pull. */
  readonly x = new Float32Array(POOL_SIZE);
  readonly y = new Float32Array(POOL_SIZE);
  readonly vx = new Float32Array(POOL_SIZE);
  readonly vy = new Float32Array(POOL_SIZE);
  readonly gravity = new Float32Array(POOL_SIZE);

  /** Slots in use, including scheduled ones. */
  live = 0;
  /** One past the highest slot ever used: loops stop here instead of walking the whole pool. */
  top = 0;
  private readonly spare = new Int32Array(POOL_SIZE);
  private spareCount = 0;

  /** Puts a particle on a wire. Returns its slot, or -1 when the pool is full and the particle is skipped. */
  spawnOnWire(wire: number, reverse: boolean, start: number, duration: number, look: Look): number {
    const slot = this.claim(ON_WIRE, start, duration, look);
    if (slot < 0) return slot;
    this.wire[slot] = wire;
    this.reverse[slot] = reverse ? 1 : 0;
    return slot;
  }

  /** Launches a free-flying particle from a world position. */
  spawnFlying(x: number, y: number, vx: number, vy: number, gravity: number, start: number, duration: number, look: Look): number {
    const slot = this.claim(FLYING, start, duration, look);
    if (slot < 0) return slot;
    this.x[slot] = x;
    this.y[slot] = y;
    this.vx[slot] = vx;
    this.vy[slot] = vy;
    this.gravity[slot] = gravity;
    return slot;
  }

  /** Progress of a slot at `now`: below 0 not started, 0..1 alive, above 1 finished. */
  progress(slot: number, now: number): number {
    return (now - (this.start[slot] ?? 0)) / (this.duration[slot] ?? 1);
  }

  /** Returns every finished particle to the pool. Call once per frame. */
  sweep(now: number): void {
    for (let slot = 0; slot < this.top; slot++) {
      if (this.mode[slot] !== FREE && this.progress(slot, now) >= 1) this.release(slot);
    }
    const before = this.top;
    while (this.top > 0 && this.mode[this.top - 1] === FREE) this.top--;
    if (this.top === before) return;
    // Slots above the new top are free by definition: drop them from the spare list so each spare stays unique and valid.
    let kept = 0;
    for (let i = 0; i < this.spareCount; i++) {
      const slot = this.spare[i] ?? 0;
      if (slot < this.top) this.spare[kept++] = slot;
    }
    this.spareCount = kept;
  }

  clear(): void {
    this.mode.fill(FREE);
    this.live = this.top = this.spareCount = 0;
  }

  private claim(mode: number, start: number, duration: number, look: Look): number {
    let slot: number;
    if (this.spareCount > 0) slot = this.spare[--this.spareCount] ?? 0;
    else if (this.top < POOL_SIZE) slot = this.top++;
    else return -1;
    this.mode[slot] = mode;
    this.start[slot] = start;
    this.duration[slot] = Math.max(1, duration);
    this.sprite[slot] = look.sprite;
    this.radius[slot] = look.radius;
    this.alpha[slot] = look.alpha;
    this.live++;
    return slot;
  }

  private release(slot: number): void {
    this.mode[slot] = FREE;
    this.spare[this.spareCount++] = slot;
    this.live--;
  }
}
