import { describe, expect, it } from 'vitest';
import { Request } from '../../engine/core/Request';
import { ConsistentHash, VNODES } from '../../engine/routing/ConsistentHash';
import { GeoRoute } from '../../engine/routing/GeoRoute';
import { Hybrid } from '../../engine/routing/Hybrid';
import { IpHash, hash32 } from '../../engine/routing/IpHash';
import { LeastConnections } from '../../engine/routing/LeastConnections';
import { LeastTime } from '../../engine/routing/LeastTime';
import type { PoolStats } from '../../engine/routing/RoundRobin';
import { WeightedRoundRobin } from '../../engine/routing/WeightedRoundRobin';

const request = (user = 1, region?: string): Request => new Request({ id: user, kind: 'read', weight: 1, bornMs: 0, user, mix: { kind: 'read', share: 1, ...(region && { region }) } });

const stats = (over: Partial<{ weight: Record<string, number>; inflight: Record<string, number>; rt: Record<string, number>; region: Record<string, string> }> = {}): PoolStats => ({
  weight: (id) => over.weight?.[id] ?? 1,
  inflight: (id) => over.inflight?.[id] ?? 0,
  rtMs: (id) => over.rt?.[id] ?? 0,
  region: (id) => over.region?.[id],
});

const tally = (picks: (string | undefined)[]): Record<string, number> => picks.reduce<Record<string, number>>((acc, id) => ({ ...acc, [id ?? '-']: (acc[id ?? '-'] ?? 0) + 1 }), {});

describe('balancing algorithms (blueprint 2.3)', () => {
  it('weighted round robin gives a weight-3 server three of every four, spread out', () => {
    const wrr = new WeightedRoundRobin();
    const picks = Array.from({ length: 8 }, () => wrr.pick(request(), ['big', 'small'], stats({ weight: { big: 3, small: 1 } })));
    expect(tally(picks)).toEqual({ big: 6, small: 2 });
    expect(picks.slice(0, 4)).toEqual(['big', 'big', 'small', 'big']); // smooth: never three in a row then one
  });

  it('least connections takes the emptiest server, breaking ties in turn', () => {
    const lc = new LeastConnections();
    expect(lc.pick(request(), ['a', 'b', 'c'], stats({ inflight: { a: 5, b: 2, c: 9 } }))).toBe('b');
    const tied = [lc.pick(request(), ['a', 'b'], stats()), lc.pick(request(), ['a', 'b'], stats())];
    expect(new Set(tied).size).toBe(2);
  });

  it('least time weighs the expected wait: a slow idle server loses to a busy fast one', () => {
    const lt = new LeastTime();
    // slow: 100 ms × 1 = 100; fast: 20 ms × (3 + 1) = 80
    expect(lt.pick(request(), ['slow', 'fast'], stats({ rt: { slow: 100, fast: 20 }, inflight: { fast: 3 } }))).toBe('fast');
    expect(lt.pick(request(), ['slow', 'fast'], stats({ rt: { slow: 100, fast: 20 }, inflight: { fast: 5 } }))).toBe('slow');
  });

  it('ip hash is sticky per user, and remaps most users when the pool grows', () => {
    const ip = new IpHash();
    const three = ['a', 'b', 'c'];
    for (let user = 1; user < 50; user++) expect(ip.pick(request(user), three)).toBe(ip.pick(request(user), three));
    const moved = Array.from({ length: 1000 }, (_, user) => ip.pick(request(user + 1), three) !== ip.pick(request(user + 1), [...three, 'd'])).filter(Boolean).length;
    expect(moved / 1000).toBeGreaterThan(0.65); // about n/(n+1) = 75%
  });

  it('consistent hashing remaps about 1/(n+1) when the pool grows, and shares the ring evenly', () => {
    const ring = new ConsistentHash();
    const three = ['a', 'b', 'c'];
    const moved = Array.from({ length: 2000 }, (_, user) => ring.pick(request(user + 1), three) !== ring.pick(request(user + 1), [...three, 'd'])).filter(Boolean).length;
    expect(moved / 2000).toBeGreaterThan(0.15);
    expect(moved / 2000).toBeLessThan(0.35); // about 1/4
    const shares = ring.shares(three);
    for (const id of three) expect(shares.get(id)).toBeGreaterThan(0.2); // 1/√100 imbalance
    expect([...shares.values()].reduce((sum, share) => sum + share, 0)).toBeCloseTo(1, 9);
    expect(VNODES).toBe(100);
  });

  it('geo sends a caller to the nearest region and falls over to the next nearest', () => {
    const geo = new GeoRoute({ eu: { us: 80, ap: 160 }, us: { eu: 80, ap: 120 } });
    const regions = { a: 'us', b: 'eu', c: 'ap' };
    expect(geo.pick(request(1, 'eu'), ['a', 'b', 'c'], stats({ region: regions }))).toBe('b');
    expect(geo.pick(request(1, 'eu'), ['a', 'c'], stats({ region: regions }))).toBe('a');
    expect(geo.pick(request(1), ['a', 'b'], stats({ region: regions }))).toBeDefined(); // no region: anything local
  });

  it('hybrid keeps a session in its group and picks the least-time server inside it', () => {
    const hybrid = new Hybrid([['a', 'b'], ['c', 'd']]);
    const pool = ['a', 'b', 'c', 'd'];
    const group = (user: number): number => (['a', 'b'].includes(hybrid.pick(request(user), pool, stats()) ?? '') ? 0 : 1);
    for (let user = 1; user < 40; user++) expect(group(user)).toBe(group(user));
    const picks = Array.from({ length: 200 }, (_, user) => hybrid.pick(request(user + 1), pool, stats({ inflight: { a: 50, c: 50 } })));
    expect(tally(picks)).toEqual(expect.objectContaining({ b: expect.any(Number), d: expect.any(Number) }));
    expect(picks.includes('a') || picks.includes('c')).toBe(false);
  });

  it('hash32 is deterministic and spreads', () => {
    expect(hash32('u1')).toBe(hash32('u1'));
    expect(hash32('u1')).not.toBe(hash32('u2'));
  });
});
