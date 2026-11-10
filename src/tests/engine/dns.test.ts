import { describe, expect, it } from 'vitest';
import { Status } from '../../engine/core/Request';
import { type Simulation, createSimulation } from '../../engine/index';
import type { DnsResolverNode } from '../../engine/nodes/DnsNodes';
import type { LevelSpec } from '../../levels/schema/LevelSpec';
import { HOST, phonebook, phonebookBoard } from '../../levels/worlds/w1-front-door/L1_1_Phonebook';
import { HOSTS, zonesBoard } from '../../levels/worlds/w1-front-door/L1_2_Zones';
import { play } from './fixtures';

/** The 1.1 board at a gentler rate, with or without the migration. */
const bench = (cache: boolean, ttlS: number, frontDoor = {}, over: Partial<LevelSpec> = {}): LevelSpec => ({
  ...phonebook,
  durationS: 20,
  board: phonebookBoard(cache, ttlS, frontDoor),
  wave: { keyframes: [{ t: 0, rps: 100 }], mix: [{ kind: 'read', share: 1, host: HOST }] },
  chaos: [],
  ...over,
});

const diamonds = (sim: Simulation, to: string): number => sim.frame.sent.filter((t) => t.dns && !t.response && t.to === to).length;

describe('DNS chain (level 1.1)', () => {
  it('with nothing cached every request walks the whole chain before it may touch the server', () => {
    const sim = createSimulation(bench(false, 300));
    let lookups = 0;
    let requests = 0;
    while (!sim.done) {
      sim.step();
      lookups += diamonds(sim, 'root');
      requests += sim.frame.ended.length;
    }
    expect(lookups).toBeGreaterThan(requests * 0.95);
    // 10 + 2 + (40 + 2 + 40) + (30 + 2 + 30) + (30 + 2 + 30) + 10 up the chain, then 2 + 20 + 2 + 2 + 2 + 2 at the server.
    expect(sim.telemetry.latency.percentile(0.5)).toBeGreaterThan(240);
    expect(sim.telemetry.latency.percentile(0.5)).toBeLessThan(300);
  });

  it('a caching resolver walks the chain once per TTL and answers everyone else from memory', () => {
    const sim = createSimulation(bench(true, 300));
    let lookups = 0;
    while (!sim.done) {
      sim.step();
      lookups += diamonds(sim, 'root');
    }
    const resolver = sim.topology.nodes.get('resolver') as DnsResolverNode;
    expect(lookups).toBeLessThan(40); // the cold first quarter second
    expect(resolver.hits).toBeGreaterThan(resolver.misses * 40);
    expect(sim.telemetry.latency.percentile(0.5)).toBeLessThan(60); // 10 + 2 + 10 to the resolver, then the server
  });

  it('browser caches keep most requests off the resolver entirely, for at most a minute', () => {
    const spec = bench(true, 300, { browserCache: true });
    const source = spec.board.nodes[0];
    if (source?.type === 'client') source.config = { ...source.config, users: 200 }; // a user every 2 s against a 60 s cap
    const sim = createSimulation(spec);
    let toResolver = 0;
    let total = 0;
    while (!sim.done) {
      sim.step();
      toResolver += diamonds(sim, 'resolver');
      total += sim.frame.ended.length;
    }
    expect(toResolver / total).toBeLessThan(0.15); // each user's first lookup, and the cold start
  });

  it('a record in demand is refreshed before it expires, so nobody queues at the expiry', () => {
    const { by } = play(createSimulation(bench(true, 2)));
    expect(by(Status.Timeout)).toBe(0);
    const sim = createSimulation(bench(true, 2));
    let late = 0;
    while (!sim.done) {
      sim.step();
      if (sim.tick > 100) for (const { request } of sim.frame.ended) if ((request.latencyMs ?? 0) > 120) late++;
    }
    expect(late).toBe(0);
  });

  it('a migration: cached records point at the old address, which answers until the grace runs out and refuses after', () => {
    const migration = { at: 5, type: 'dnsIpChange' as const, target: 'app', durationS: 2, label: 'move' };
    const stale = play(createSimulation(bench(true, 30, {}, { chaos: [migration] })));
    expect(stale.by(Status.Unavailable)).toBeGreaterThan(100 * 10); // the old address is dead from 7 s to the end at 20 s... 
    const fresh = play(createSimulation(bench(true, 1, {}, { chaos: [migration] })));
    expect(fresh.by(Status.Unavailable)).toBe(0); // a 1 s TTL is inside a 2 s grace
  });

  it('a name the zone does not know is a 503 at the source; a wildcard record catches everything', () => {
    const unknown = zonesBoard({ 'nothing.alienbank.com': 'app' }, false, 'M');
    const sim = createSimulation({ ...bench(false, 300), board: unknown, wave: { keyframes: [{ t: 0, rps: 50 }], mix: [{ kind: 'read', share: 1, host: HOSTS.docs }] } });
    const { by } = play(sim);
    expect(by(Status.Ok)).toBe(0);
    expect(by(Status.Unavailable)).toBeGreaterThan(700); // 50 RPS until the Meltdown at 15 s

    const wild = createSimulation({ ...bench(false, 300), board: zonesBoard({ '*': 'docs' }, false, 'M'), wave: { keyframes: [{ t: 0, rps: 50 }], mix: [{ kind: 'read', share: 1, host: HOSTS.courses }] } });
    wild.run();
    expect(wild.topology.nodes.get('docs')?.rho).toBeGreaterThan(0.05);
    expect(wild.topology.nodes.get('app')?.rho).toBe(0);
  });
});
