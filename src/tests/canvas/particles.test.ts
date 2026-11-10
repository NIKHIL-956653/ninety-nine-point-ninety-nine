import { describe, expect, it } from 'vitest';
import { distanceTo, pointAlong, wireCurve } from '../../canvas/Bezier';
import { DEATH_WAVE_SPEED, HealthFx, stressColour } from '../../canvas/HealthFx';
import { inPort, outPort } from '../../canvas/NodeGlyphs';
import { mix, withAlpha } from '../../canvas/Palette';
import { ParticleLayer, crossingMs } from '../../canvas/ParticleLayer';
import { FREE, ON_WIRE, POOL_SIZE, ParticlePool } from '../../canvas/ParticlePool';
import type { SpriteAtlas } from '../../canvas/SpriteAtlas';
import { WireLayer } from '../../canvas/WireLayer';
import { createSimulation } from '../../engine/index';
import { flatWave, level } from '../engine/fixtures';

const look = { sprite: 3, radius: 5, alpha: 1 };

describe('Bezier', () => {
  const curve = wireCurve({ x: 0, y: 0 }, { x: 300, y: 120 });

  it('starts and ends on its ports and leaves horizontally', () => {
    expect(pointAlong(curve, 0, { x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    const end = pointAlong(curve, 1, { x: 0, y: 0 });
    expect(end.x).toBeCloseTo(300, 3);
    expect(end.y).toBeCloseTo(120, 3);
    expect(pointAlong(curve, 0.02, { x: 0, y: 0 }).y).toBeLessThan(1);
  });

  it('moves at an even pace: equal shares of the wire are equal distances', () => {
    const steps = Array.from({ length: 11 }, (_, i) => pointAlong(curve, i / 10, { x: 0, y: 0 }));
    const hops = steps.slice(1).map((p, i) => Math.hypot(p.x - (steps[i]?.x ?? 0), p.y - (steps[i]?.y ?? 0)));
    expect(Math.max(...hops) / Math.min(...hops)).toBeLessThan(1.05);
    expect(curve.length).toBeGreaterThan(Math.hypot(300, 120));
  });

  it('measures distance to the wire for hit-testing', () => {
    const mid = pointAlong(curve, 0.5, { x: 0, y: 0 });
    expect(distanceTo(curve, mid.x, mid.y)).toBeLessThan(2);
    expect(distanceTo(curve, mid.x, mid.y + 40)).toBeGreaterThan(20);
  });
});

describe('ParticlePool', () => {
  it('recycles finished particles and never allocates past its size', () => {
    const pool = new ParticlePool();
    for (let i = 0; i < POOL_SIZE; i++) expect(pool.spawnOnWire(0, false, 0, 100, look)).toBe(i);
    expect(pool.spawnOnWire(0, false, 0, 100, look)).toBe(-1); // full: the particle is skipped, not an error
    expect(pool.live).toBe(POOL_SIZE);
    pool.sweep(150);
    expect([pool.live, pool.top]).toEqual([0, 0]);
    expect(pool.spawnFlying(1, 2, 3, 4, 5, 200, 50, look)).toBe(0);
  });

  it('reuses a freed slot in the middle without disturbing its neighbours', () => {
    const pool = new ParticlePool();
    pool.spawnOnWire(0, false, 0, 1000, look);
    const short = pool.spawnOnWire(1, true, 0, 100, look);
    pool.spawnOnWire(2, false, 0, 1000, look);
    pool.sweep(500);
    expect([pool.live, pool.top, pool.mode[short]]).toEqual([2, 3, FREE]);
    expect(pool.spawnOnWire(7, false, 500, 100, look)).toBe(short);
    expect([pool.mode[short], pool.wire[short], pool.reverse[short]]).toEqual([ON_WIRE, 7, 0]);
  });

  it('reports progress before, during and after a particle’s life', () => {
    const pool = new ParticlePool();
    const slot = pool.spawnOnWire(0, false, 1000, 400, look);
    expect(pool.progress(slot, 900)).toBeLessThan(0);
    expect(pool.progress(slot, 1200)).toBeCloseTo(0.5, 9);
    expect(pool.progress(slot, 1500)).toBeGreaterThan(1);
  });

  it('survives long churn with every slot accounted for', () => {
    const pool = new ParticlePool();
    for (let now = 0; now < 20_000; now += 16) {
      for (let i = 0; i < 12; i++) pool.spawnOnWire(i, false, now, 100 + ((now + i * 37) % 900), look);
      pool.sweep(now);
    }
    pool.sweep(1e9);
    expect([pool.live, pool.top]).toEqual([0, 0]);
  });
});

describe('HealthFx', () => {
  const settle = (fx: HealthFx, rho: number, alive = true) => {
    let stress = fx.update('n', rho, alive, 0, 16);
    for (let now = 16; now < 3000; now += 16) stress = fx.update('n', rho, alive, now, 16);
    return stress;
  };

  it('a calm node is still; a hot one pulses; a critical one shakes, blooms and burns', () => {
    const calm = settle(new HealthFx(), 0.5);
    expect([calm.scale, Math.abs(calm.dx), calm.bloom, calm.embers]).toEqual([1, 0, 0, 0]);
    const fx = new HealthFx();
    let [maxScale, maxShake, embers] = [1, 0, 0];
    for (let now = 0; now < 4000; now += 16) {
      const stress = fx.update('n', 1.2, true, now, 16);
      [maxScale, maxShake, embers] = [Math.max(maxScale, stress.scale), Math.max(maxShake, Math.abs(stress.dx)), embers + stress.embers];
    }
    expect(maxScale).toBeGreaterThan(1.03);
    expect(maxScale).toBeLessThanOrEqual(1.04 + 1e-9);
    expect(maxShake).toBeGreaterThan(1.5);
    expect(embers).toBeGreaterThan(50);
    expect(settle(fx, 1.2).bloom).toBe(1);
  });

  it('eases the drawn load toward the real one instead of jumping', () => {
    const fx = new HealthFx();
    expect(fx.update('n', 1, true, 0, 16).load).toBeLessThan(0.2);
    expect(settle(fx, 1).load).toBeCloseTo(1, 3);
  });

  it('reduced motion keeps colour and bloom but drops pulse, shake and embers', () => {
    const fx = new HealthFx();
    fx.reducedMotion = true;
    const stress = settle(fx, 1.2);
    expect([stress.scale, stress.dx, stress.embers]).toEqual([1, 0, 0]);
    expect(stress.bloom).toBe(1);
  });

  it('a death starts a grey wave travelling at 400 world units a second', () => {
    const fx = new HealthFx();
    fx.update('n', 0.5, true, 0, 16);
    expect(fx.waveRadius('n', 500)).toBe(0);
    fx.update('n', 0, false, 1000, 16);
    expect(fx.waveRadius('n', 1500)).toBe(DEATH_WAVE_SPEED / 2);
    fx.update('n', 0.1, true, 2000, 16);
    expect(fx.diedAt('n')).toBeUndefined();
  });

  it('rings are green below 70%, amber to 85%, red above', () => {
    expect([0.5, 0.7, 0.85, 0.9].map((load) => stressColour(load, 'green', 'amber', 'red'))).toEqual(['green', 'amber', 'amber', 'red']);
  });
});

describe('wires and particles from a live run', () => {
  const bench = (rps: number, wave = flatWave(rps)) => {
    const sim = createSimulation(level({ wave }));
    const wires = new WireLayer();
    const particles = new ParticleLayer({} as SpriteAtlas, wires);
    const tick = () => {
      const start = sim.tick * 50;
      sim.step();
      wires.sync(sim.topology);
      wires.note(sim);
      particles.ingest(sim, start, sim.tick * 50);
    };
    return { sim, wires, particles, tick };
  };

  it('builds one wire per link, from output port to input port', () => {
    const { wires, tick } = bench(10);
    tick();
    expect(wires.wires.map((wire) => `${wire.from}>${wire.to}`)).toEqual(['src>app', 'app>db']);
    const points = wires.wires[0]?.curve.points ?? [];
    expect([points[0], points[1]]).toEqual([outPort(0, 0).x, 0]);
    expect([points[6], points[7]]).toEqual([inPort(240, 0).x, 0]);
    expect(wires.indexOf('app', 'src')).toBe(-1);
  });

  it('wire load follows traffic over what the far node can serve', () => {
    const { wires, tick } = bench(100);
    for (let i = 0; i < 100; i++) tick();
    expect(wires.wires[0]?.load).toBeCloseTo(100 / 200, 1); // into an App Server S
    expect(wires.wires[1]?.load).toBeCloseTo(100 / 500, 1); // into a SQL S
  });

  it('a wire remembers failures at its far end, and a dead node cuts off everything downstream as the wave arrives', () => {
    const { sim, wires, tick } = bench(400); // twice what the server takes
    for (let i = 0; i < 100; i++) tick();
    expect(wires.wires[0]?.recent.filter((outcome) => outcome === 2).length).toBeGreaterThan(5);
    expect(wires.wires[1]?.recent.every((outcome) => outcome === 0)).toBe(true);

    sim.topology.nodes.get('app')?.crash(sim.tick);
    expect([...wires.cutOff(sim.topology, () => 10)]).toEqual([]);
    expect([...wires.cutOff(sim.topology, () => 400)]).toEqual([1]);
  });

  it('every wire crossing becomes a particle, each leg of a request after the one before', () => {
    const oneRequest = { keyframes: [{ t: 0, rps: 20 }, { t: 0.04, rps: 20 }, { t: 0.05, rps: 0 }], mix: flatWave(1).mix };
    const { particles, tick } = bench(20, oneRequest);
    for (let i = 0; i < 4; i++) tick(); // born 50 ms in, answered by 80 ms
    const { pool } = particles;
    expect(pool.live).toBe(4); // out, on to the database, and back twice
    const legs = [0, 1, 2, 3].map((slot) => ({ start: pool.start[slot] ?? 0, end: (pool.start[slot] ?? 0) + (pool.duration[slot] ?? 0), back: pool.reverse[slot] }));
    expect(legs.map((leg) => leg.back)).toEqual([0, 0, 1, 1]);
    for (let i = 1; i < legs.length; i++) expect(legs[i]?.start).toBeGreaterThanOrEqual((legs[i - 1]?.end ?? 0) - 1e-3);
  });

  it('crossings are slowed to be watchable, and slower links still look slower', () => {
    expect(crossingMs(2)).toBe(320);
    expect(crossingMs(80)).toBeGreaterThan(crossingMs(2) * 2.5);
    expect(crossingMs(0)).toBe(320);
  });
});

describe('Palette', () => {
  it('blends and fades hex colours', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix(mix('#000000', '#ffffff', 0.5), '#ff0000', 1)).toBe('#ff0000');
    expect(withAlpha('#f43f5e', 0.25)).toBe('rgba(244, 63, 94, 0.25)');
  });
});
