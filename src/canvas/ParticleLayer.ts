import type { Transit } from '../engine/core/HopRouter';
import type { Request } from '../engine/core/Request';
import type { Simulation } from '../engine/core/Simulation';
import { pointAlong } from './Bezier';
import type { Camera } from './Camera';
import { inPort } from './NodeGlyphs';
import { FLYING, FREE, type Look, ON_WIRE, ParticlePool } from './ParticlePool';
import { type Shape, type SpriteAtlas, type SpriteColour, spriteId } from './SpriteAtlas';
import type { WireLayer } from './WireLayer';

/** Turns each tick's engine events into pooled particles and draws them every frame (blueprint 3.2). */

const TRAIL_LIMIT = 3000; // above this many live particles the ghost trails are dropped
const TRAIL = [0.6, 0.35, 0.15];
const FORWARD: Partial<Record<Request['kind'], [Shape, SpriteColour]>> = { write: ['diamond', 'write'], message: ['square', 'write'], dns: ['diamond', 'dns'], bot: ['triangle', 'bot'], leak: ['key', 'bot'] };

/** Screen time to cross a wire: a 2 ms hop is an eighth of a frame, so crossings are stretched to be watchable, and slower links still look slower. */
export const crossingMs = (transitMs: number): number => 320 + 110 * Math.log2(Math.max(1, transitMs / 2));

const look = (shape: Shape, colour: SpriteColour, radius: number, alpha: number): Look => ({ sprite: spriteId(shape, colour), radius, alpha });

export class ParticleLayer {
  readonly pool = new ParticlePool();
  /** Visual time at which each request's last particle lands, so its next one starts after it. */
  private readonly busyUntil = new Map<number, number>();
  private readonly point = { x: 0, y: 0 };

  constructor(public atlas: SpriteAtlas, private readonly wires: WireLayer) {}

  /** Once per tick: one particle per wire crossing, and an effect for every request that ended badly. `now` is visual ms. */
  ingest(sim: Simulation, tickStartMs: number, now: number): void {
    for (const transit of sim.frame.sent) {
      const { request, response } = transit;
      const wire = response ? this.wires.indexOf(transit.to, transit.from) : this.wires.indexOf(transit.from, transit.to);
      if (wire < 0) continue;
      const start = Math.max(now + transit.departMs - tickStartMs, this.busyUntil.get(request.id) ?? 0);
      const duration = crossingMs(transit.atMs - transit.departMs);
      const [shape, colour] = this.look(transit);
      const radius = (transit.dns ? 2.5 : response ? 3 : 4) + 10 * Math.min(1, (response ? request.responseBytes : request.bytes) / 1e6); // size is payload
      this.pool.spawnOnWire(wire, response, start, duration, look(shape, colour, radius, (transit.dns ? 0.4 : 0.55) + 0.45 * Math.min(1, request.weight / 20)));
      this.busyUntil.set(request.id, start + duration);
    }
    for (const { request, at } of sim.frame.ended) {
      const status = request.status ?? 0;
      const where = sim.topology.positions.get(at);
      const start = Math.max(now, this.busyUntil.get(request.id) ?? 0);
      this.busyUntil.delete(request.id);
      if (!where || status < 400) continue;
      const edge = sim.topology.clients.has(at) ? where : inPort(where.x, where.y);
      if (status === 504) this.pool.spawnFlying(edge.x, edge.y - 30, 0, -22, 0, start, 1100, look('hourglass', 'error', 9, 1));
      else if (status >= 500) this.drop(edge.x, edge.y, start);
      else this.pool.spawnFlying(edge.x, edge.y, -90, -30, 160, start, 700, look('triangle', 'clientErr', 7, 1)); // a 4xx bounces off
    }
  }

  /** Shape carries status and colour carries kind (blueprint 3.2): lookups are white diamonds, 3xx answers yellow arrows, stolen secrets purple keys. */
  private look({ request, response, dns, redirect }: Transit): readonly [Shape, SpriteColour] {
    if (dns) return ['diamond', 'dns'];
    if (response) return redirect ? ['arrow', 'redirect'] : ['circle', 'hit'];
    return FORWARD[request.kind] ?? ['circle', 'read'];
  }

  /** A 5xx at a node's edge: a red skull and six sparks. */
  drop(x: number, y: number, start: number): void {
    this.pool.spawnFlying(x, y, -14, -34, 0, start, 900, look('skull', 'error', 9, 1));
    for (let i = 0; i < 6; i++) {
      const angle = Math.PI * (0.6 + 0.8 * Math.random());
      const speed = 60 + 90 * Math.random();
      this.pool.spawnFlying(x, y, Math.cos(angle) * speed, -Math.sin(angle) * speed, 260, start, 450, look('spark', 'error', 4, 0.9));
    }
  }

  /** An ember rising off a node that is on fire. */
  ember(x: number, y: number, now: number): void {
    this.pool.spawnFlying(x + (Math.random() - 0.5) * 80, y - 28, (Math.random() - 0.5) * 30, -50 - 40 * Math.random(), -30, now, 800, look('spark', 'write', 4, 0.9));
  }

  clear(): void {
    this.pool.clear();
    this.busyUntil.clear();
  }

  /** Clears the particle canvas and draws every live particle with additive blending. `now` is visual ms. */
  draw(ctx: CanvasRenderingContext2D, camera: Camera, dpr: number, now: number): void {
    const { pool, point } = this;
    pool.sweep(now);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    const trails = pool.live <= TRAIL_LIMIT;
    const zoom = camera.zoom;
    const size = Math.min(1.6, Math.max(0.6, zoom));
    const [ox, oy] = [camera.viewW / 2 - camera.x * zoom, camera.viewH / 2 - camera.y * zoom];
    for (let slot = 0; slot < pool.top; slot++) {
      const mode = pool.mode[slot];
      const progress = pool.progress(slot, now);
      if (mode === FREE || progress < 0 || progress >= 1) continue;
      const [sprite, radius, alpha] = [pool.sprite[slot] ?? 0, (pool.radius[slot] ?? 4) * size, pool.alpha[slot] ?? 1];
      if (mode === ON_WIRE) {
        const curve = this.wires.wires[pool.wire[slot] ?? -1]?.curve;
        if (!curve) continue;
        const direction = pool.reverse[slot] ? -1 : 1;
        const along = direction > 0 ? progress : 1 - progress;
        for (let ghost = trails ? TRAIL.length : 0; ghost >= 0; ghost--) {
          pointAlong(curve, along - direction * ghost * 0.03, point);
          const fade = ghost === 0 ? 1 : (TRAIL[ghost - 1] ?? 0);
          this.atlas.draw(ctx, sprite, (point.x * zoom + ox) * dpr, (point.y * zoom + oy) * dpr, radius * (1 - 0.14 * ghost), alpha * fade);
        }
      } else if (mode === FLYING) {
        const age = (progress * (pool.duration[slot] ?? 0)) / 1000;
        const x = (pool.x[slot] ?? 0) + (pool.vx[slot] ?? 0) * age;
        const y = (pool.y[slot] ?? 0) + (pool.vy[slot] ?? 0) * age + 0.5 * (pool.gravity[slot] ?? 0) * age * age;
        this.atlas.draw(ctx, sprite, (x * zoom + ox) * dpr, (y * zoom + oy) * dpr, radius, alpha * (1 - progress * progress));
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
}
