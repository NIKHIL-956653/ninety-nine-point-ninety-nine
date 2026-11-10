import { describe, expect, it } from 'vitest';
import { Status } from '../../engine/core/Request';
import { Rng } from '../../engine/core/Rng';
import { TICK_MS, secondsToTicks } from '../../engine/core/Tick';
import { ClientNode, V_MAX, waveRps } from '../../engine/nodes/ClientNode';
import type { WaveSpec } from '../../levels/schema/WaveSpec';
import { flatWave } from './fixtures';

/** Level 0.1's wave: 3 RPS flat to 1:00, ramp to 5 by 2:00, hold. */
const cashierWave: WaveSpec = {
  keyframes: [
    { t: 0, rps: 3 },
    { t: 60, rps: 3 },
    { t: 120, rps: 5 },
    { t: 180, rps: 5 },
  ],
  mix: [{ kind: 'read', share: 1 }],
};

function spawnFor(client: ClientNode, seconds: number, rng = new Rng(1)) {
  let id = 0;
  return Array.from({ length: secondsToTicks(seconds) }, (_, tick) => client.spawn(tick, rng, () => id++)).flat();
}

describe('waveRps', () => {
  it('interpolates linearly between keyframes and holds the ends', () => {
    expect(waveRps(cashierWave, 0)).toBe(3);
    expect(waveRps(cashierWave, 30)).toBe(3);
    expect(waveRps(cashierWave, 90)).toBeCloseTo(4, 12);
    expect(waveRps(cashierWave, 105)).toBeCloseTo(4.5, 12);
    expect(waveRps(cashierWave, 120)).toBe(5);
    expect(waveRps(cashierWave, 999)).toBe(5);
    expect(waveRps({ keyframes: [], mix: [] }, 5)).toBe(0);
  });
});

describe('ClientNode: spawning', () => {
  it('loses nothing to rounding: 3 RPS is exactly 180 requests a minute', () => {
    expect(spawnFor(new ClientNode({ id: 'src' }, flatWave(3)), 60)).toHaveLength(180);
  });

  it('paces particles evenly, stamping each with its exact birth time inside the tick', () => {
    const born = spawnFor(new ClientNode({ id: 'src' }, flatWave(3)), 10).map((r) => r.bornMs);
    const gaps = born.slice(1).map((ms, i) => ms - (born[i] ?? 0));
    expect(Math.min(...gaps)).toBeCloseTo(1000 / 3, 6);
    expect(Math.max(...gaps)).toBeCloseTo(1000 / 3, 6);
    expect(born[0]).toBeCloseTo(1000 / 3, 6); // not on a tick boundary
  });

  it('every particle is born inside the tick that spawned it', () => {
    const client = new ClientNode({ id: 'src' }, flatWave(170));
    const rng = new Rng(1);
    let id = 0;
    for (let tick = 0; tick < 200; tick++) {
      for (const r of client.spawn(tick, rng, () => id++)) {
        expect(r.bornMs).toBeGreaterThan(tick * TICK_MS);
        expect(r.bornMs).toBeLessThanOrEqual((tick + 1) * TICK_MS + 1e-9);
      }
    }
  });

  it('below V_MAX every particle is one request', () => {
    const born = spawnFor(new ClientNode({ id: 'src' }, flatWave(250)), 2);
    expect(born).toHaveLength(500);
    expect(born.every((r) => r.weight === 1)).toBe(true);
  });

  it('above V_MAX the particle count is capped and weight carries the rest: 10,000 RPS is 300 orbs of 33.3', () => {
    const born = spawnFor(new ClientNode({ id: 'src' }, flatWave(10_000)), 2);
    expect(born).toHaveLength(2 * V_MAX);
    expect(born[0]?.weight).toBeCloseTo(33.333, 3);
    expect(born.reduce((sum, r) => sum + r.weight, 0)).toBeCloseTo(20_000, 6);
  });

  it('follows the ramp: level 0.1 emits 180 + 240 + 300 requests over its three minutes', () => {
    const count = spawnFor(new ClientNode({ id: 'src' }, cashierWave), 180).length;
    expect(count).toBeGreaterThanOrEqual(719); // the ramp is sampled once per tick
    expect(count).toBeLessThanOrEqual(720);
  });

  it('a chaos multiplier applies only inside its window', () => {
    const client = new ClientNode({ id: 'src' }, flatWave(100));
    client.multiply(secondsToTicks(2), secondsToTicks(3), 1.5);
    expect(client.rateAt(secondsToTicks(2) - 1)).toBe(100);
    expect(client.rateAt(secondsToTicks(2))).toBe(150);
    expect(client.rateAt(secondsToTicks(3))).toBe(100);
    expect(spawnFor(client, 5)).toHaveLength(550);
  });

  it('emits its share of the wave and stamps its own timeout', () => {
    const born = spawnFor(new ClientNode({ id: 'india', share: 0.25, timeoutMs: 800 }, flatWave(400)), 1);
    expect(born).toHaveLength(100);
    expect(born[0]?.timeoutMs).toBe(800);
  });

  it('splits the mix by share and labels each request', () => {
    const wave = flatWave(200, [
      { kind: 'read', share: 0.8, endpoint: 'GET /users', bytes: 512 },
      { kind: 'write', share: 0.2, endpoint: 'POST /users' },
    ]);
    const born = spawnFor(new ClientNode({ id: 'src' }, wave), 50, new Rng('mix'));
    const writes = born.filter((r) => r.kind === 'write');
    expect(writes.length / born.length).toBeCloseTo(0.2, 1);
    expect(writes[0]?.endpoint).toBe('POST /users');
    expect(born.find((r) => r.kind === 'read')).toMatchObject({ endpoint: 'GET /users', bytes: 512 });
  });

  it('rejects a mix that does not add up', () => {
    expect(() => new ClientNode({ id: 'src' }, flatWave(1, [{ kind: 'read', share: 0.7 }]))).toThrow(RangeError);
  });

  it('draws Zipf keys when it has a dataset: rank 1 is the most popular', () => {
    const born = spawnFor(new ClientNode({ id: 'src', keys: { count: 1000 } }, flatWave(200)), 20, new Rng('keys'));
    const top = born.filter((r) => r.key === 1).length / born.length;
    expect(top).toBeCloseTo(0.1336, 1); // 1 / H(1000)
    expect(born.every((r) => r.key !== undefined && r.key >= 1 && r.key <= 1000)).toBe(true);
  });
});

describe('ClientNode: timeouts', () => {
  it('gives up on exactly the requests past their deadline, oldest first', () => {
    const client = new ClientNode({ id: 'src', timeoutMs: 1000 }, flatWave(10));
    const born = spawnFor(client, 2); // 20 requests, born at 100, 200, ... 2000 ms
    const timedOut = client.expire(1550);
    expect(timedOut).toEqual(born.slice(0, 5)); // born at 100..500
    expect(timedOut.every((r) => r.status === Status.Timeout && r.latencyMs === 1000)).toBe(true);
    expect(client.expire(1550)).toEqual([]);
  });

  it('does not time out a request that was answered in time', () => {
    const client = new ClientNode({ id: 'src', timeoutMs: 1000 }, flatWave(10));
    const born = spawnFor(client, 1);
    born[0]?.complete(Status.Ok, 130);
    const timedOut = client.expire(1250);
    expect(timedOut).toEqual([born[1]]);
    expect(born[0]?.status).toBe(Status.Ok);
  });
});
