import { describe, expect, it } from 'vitest';
import { Status } from '../../engine/core/Request';
import { TICK_MS } from '../../engine/core/Tick';
import { createSimulation } from '../../engine/index';
import type { LogEvent } from '../../engine/metrics/LogEvents';
import { DEFAULT_HEALTH, HealthChecker, type HealthConfig } from '../../engine/routing/HealthChecker';
import type { ChaosEntry } from '../../levels/schema/LevelSpec';
import { app, client, db, flatWave, lb, level, play, sign, wires } from './fixtures';

const rho = (sim: ReturnType<typeof createSimulation>, id: string): number => sim.topology.nodes.get(id)?.rho ?? NaN;

/** 300 RPS into a balancer over three App Server S (200 RPS each), one shared database. */
const pool = (health: Partial<HealthConfig> | undefined, chaos: ChaosEntry[] = [], durationS = 10) =>
  level({
    durationS,
    board: {
      nodes: [client(), lb('lb', health ? { health } : {}), app('a'), app('b'), app('c'), db('db', { tier: 'L' })],
      links: wires('src>lb', 'lb>a', 'lb>b', 'lb>c', 'a>db', 'b>db', 'c>db'),
    },
    wave: flatWave(300),
    chaos,
  });

const FAST: HealthConfig = { ...DEFAULT_HEALTH, enabled: true, intervalMs: 1000, timeoutMs: 500, unhealthyThreshold: 1, healthyThreshold: 1 };
const crash = (silent: boolean): ChaosEntry => ({ at: 2, type: 'nodeCrash', target: 'b', silent, durationS: 4, label: 'b closes' });
const poolChanges = (events: readonly LogEvent[]) => events.filter((event) => event.code === 'POOL_CHANGE').map((event) => [event.tick, event.fields.to]);

describe('Static Router: fixed key ranges to fixed servers', () => {
  const board = (second: string) => ({
    nodes: [client('src', { keys: { weights: [3, 1] } }), sign('sign', [{ upTo: 1, to: 'a' }, { upTo: 2, to: second }]), app('a'), app('b'), db()],
    links: wires('src>sign', 'sign>a', 'sign>b', 'a>db', 'b>db'),
  });

  it('splits by key and never by load: 75 RPS and 25 RPS onto two 200 RPS servers', () => {
    const sim = createSimulation(level({ board: board('b') }));
    sim.run();
    expect(rho(sim, 'a')).toBeCloseTo(75 / 200, 1);
    expect(rho(sim, 'b')).toBeCloseTo(25 / 200, 1);
    expect(sim.telemetry.byClass['2xx']).toBe(sim.telemetry.terminal);
  });

  it('a range that points at nothing is a 503 for everyone in it', () => {
    const { by } = play(createSimulation(level({ board: board('nowhere') })));
    expect(by(Status.Unavailable)).toBeGreaterThan(200);
    expect(by(Status.Unavailable)).toBeLessThan(300);
    expect(by(Status.Ok) + by(Status.Unavailable)).toBeGreaterThan(990); // the rest are still on a wire at the bell
  });
});

describe('Load Balancer: round robin', () => {
  it('levels every server to the same load, and adds one millisecond', () => {
    const sim = createSimulation(pool(undefined));
    sim.run();
    for (const id of ['a', 'b', 'c']) expect(rho(sim, id)).toBeCloseTo(0.5, 1);
    // six wires out and back (12 ms) + balancer 1 + server 20 + database 2
    expect(sim.telemetry.latency.meanMs).toBeCloseTo(35, 6);
  });

  it('a server that refuses connections costs nothing: the request goes to the next one at once', () => {
    const sim = createSimulation(pool(undefined, [crash(false)]));
    const { by, events } = play(sim);
    expect(by(Status.Timeout)).toBe(0);
    expect(by(Status.Unavailable)).toBeLessThan(5); // only what was inside b when it died
    expect(by(Status.Ok)).toBeGreaterThan(2980);
    expect(poolChanges(events)).toEqual([]); // health checks are off: it never learns, it just retries
  });

  it('a server that goes silent swallows its third of the traffic when health checks are off', () => {
    const { by } = play(createSimulation(pool(undefined, [crash(true)])));
    // 100 RPS to b for 4 s, each one waiting out its 3 s timeout
    expect(by(Status.Timeout)).toBeGreaterThan(390);
    expect(by(Status.Timeout)).toBeLessThan(410);
  });

  it('with health checks on, the silent server is out of the pool within one interval and back when it answers', () => {
    const { by, events } = play(createSimulation(pool(FAST, [crash(true)])));
    const changes = poolChanges(events);
    expect(changes.map(([, to]) => to)).toEqual(['ejected from the pool', 'back in the pool']);
    const [ejectedAt, backAt] = changes.map(([tick]) => Number(tick) * TICK_MS);
    expect(ejectedAt).toBeGreaterThan(2500); // the probe sent at 2.0 s missed its 500 ms deadline
    expect(ejectedAt).toBeLessThanOrEqual(2600);
    expect(backAt).toBeGreaterThanOrEqual(6000);
    expect(backAt).toBeLessThanOrEqual(7100); // the 6.0 s probe left before b had booted; the 7.0 s one passes
    expect(by(Status.Timeout)).toBeGreaterThan(40); // about 0.55 s of b's share
    expect(by(Status.Timeout)).toBeLessThan(70);
  });

  it('probes are not customers: they never reach the scoreboard', () => {
    const quiet = pool(FAST);
    quiet.wave = flatWave(0);
    const sim = createSimulation(quiet);
    sim.run();
    expect(sim.telemetry.terminal).toBe(0);
    expect(sim.verdict().availability).toBe(1);
  });
});

describe('HealthChecker: thresholds', () => {
  const config: HealthConfig = { ...DEFAULT_HEALTH, enabled: true, intervalMs: 1000, timeoutMs: 500 };
  const tickOf = (ms: number): number => ms / TICK_MS;

  it('is off by default, and then every wired server counts as healthy', () => {
    const checker = new HealthChecker('lb', DEFAULT_HEALTH);
    expect(checker.tick(0, ['a'])).toEqual([]);
    expect(checker.healthy(['a', 'b'])).toEqual(['a', 'b']);
  });

  it('ejects after two missed probes in a row, not one, and readmits after two passes', () => {
    const events: LogEvent[] = [];
    const checker = new HealthChecker('lb', config, (event) => events.push(event));
    const probe = (ms: number) => checker.tick(tickOf(ms), ['a'])[0]?.request;

    probe(0); // never answered
    for (let ms = 50; ms < 1000; ms += 50) checker.tick(tickOf(ms), ['a']);
    expect(checker.healthy(['a'])).toEqual(['a']);
    expect(checker.state('a')).toBe('probing');

    probe(1000); // never answered either
    for (let ms = 1050; ms < 2000; ms += 50) checker.tick(tickOf(ms), ['a']);
    expect(checker.healthy(['a'])).toEqual([]);
    expect(checker.state('a')).toBe('ejected');

    for (const ms of [2000, 3000]) {
      const sent = probe(ms);
      if (!sent) throw new Error('no probe sent');
      checker.answered(sent, ms + 30);
      if (ms === 2000) expect(checker.healthy(['a'])).toEqual([]);
    }
    expect(checker.healthy(['a'])).toEqual(['a']);
    expect(events.map((event) => event.fields.to)).toEqual(['ejected from the pool', 'back in the pool']);
  });

  it('an answer that arrives after the deadline is a miss', () => {
    const checker = new HealthChecker('lb', { ...config, unhealthyThreshold: 1 });
    const sent = checker.tick(0, ['a'])[0]?.request;
    if (!sent) throw new Error('no probe sent');
    checker.answered(sent, 501);
    expect(checker.healthy(['a'])).toEqual([]);
  });
});

describe('HealthChecker: passive checks and the flapping guard', () => {
  const passive: HealthConfig = { ...DEFAULT_HEALTH, enabled: true, passive: true, cooldownMs: 2000, intervalMs: 60_000, flappingGuard: false };
  const outcomes = (checker: HealthChecker, target: string, results: boolean[], fromTick = 0): void => results.forEach((ok, i) => checker.outcome(target, ok, fromTick + i));

  it('ejects a server once more than half of its last 100 answers were bad, and lets one request decide after the cooldown', () => {
    const events: LogEvent[] = [];
    const checker = new HealthChecker('lb', passive, (event) => events.push(event));
    outcomes(checker, 'a', Array.from({ length: 100 }, (_, i) => i % 2 === 0)); // exactly half: still in
    expect(checker.healthy(['a'])).toEqual(['a']);
    outcomes(checker, 'a', [false], 100); // 51 of the last 100
    expect(checker.healthy(['a'])).toEqual([]);
    checker.tick(120, ['a']); // 1 s later: still cooling down
    expect(checker.healthy(['a'])).toEqual([]);
    checker.tick(141, ['a']); // past the 2 s cooldown: half-open, one request goes through
    expect(checker.healthy(['a'])).toEqual(['a']);
    expect(checker.state('a')).toBe('probing');
    checker.outcome('a', false, 142); // and fails: out again for another cooldown
    expect(checker.healthy(['a'])).toEqual([]);
    checker.tick(183, ['a']);
    expect(checker.healthy(['a'])).toEqual(['a']);
    checker.outcome('a', true, 184); // passes: fully back
    expect(checker.state('a')).toBe('healthy');
    expect(events.map((event) => event.fields.to)).toEqual(['ejected from the pool', 'back in the pool', 'ejected from the pool', 'back in the pool']);
  });

  it('a server that flaps is held out for a minute after its third state change', () => {
    const events: LogEvent[] = [];
    const config: HealthConfig = { ...DEFAULT_HEALTH, enabled: true, intervalMs: 1000, timeoutMs: 500, unhealthyThreshold: 1, healthyThreshold: 1 };
    const checker = new HealthChecker('lb', config, (event) => events.push(event));
    const probe = (ms: number, answer: boolean): void => {
      const sent = checker.tick(ms / TICK_MS, ['a'])[0]?.request;
      if (!sent) throw new Error('no probe');
      if (answer) checker.answered(sent, ms + 10);
      else checker.tick((ms + 600) / TICK_MS, []); // let it miss its deadline
    };
    probe(0, false); // out (1)
    probe(1000, true); // in (2)
    probe(2000, false); // out (3): flapping, held
    expect(events.map((event) => event.fields.to)).toEqual(['ejected from the pool', 'back in the pool', 'held out of the pool: flapping']);
    probe(3000, true);
    probe(4000, true);
    expect(checker.healthy(['a'])).toEqual([]); // passing probes do not end the hold
    probe(63_000, true);
    expect(checker.healthy(['a'])).toEqual(['a']);
  });
});
