import { describe, expect, it } from 'vitest';
import { Request, Status } from '../../engine/core/Request';
import { Rng } from '../../engine/core/Rng';
import { RateAccumulator, TICK_MS, secondsToTicks } from '../../engine/core/Tick';
import { type NodeConfig, type NodeEvent, NodeBase, type Served, healthFor } from '../../engine/nodes/NodeBase';

/** App Server S from the price list: 4 workers x 20 ms = 200 RPS, $40. Errors off unless a test wants them. */
function makeNode(overrides: Partial<NodeConfig> = {}) {
  const events: NodeEvent[] = [];
  const config: NodeConfig = { id: 'app-1', type: 'app-server', workerThreads: 4, baseLatencyMs: 20, monthlyCost: 40, errorRate: 0, ...overrides };
  return { node: new NodeBase(config, (event) => events.push(event)), events, codes: () => events.map((e) => e.code) };
}

let nextId = 1;
const request = (bornMs: number, weight = 1): Request => new Request({ id: nextId++, kind: 'read', weight, bornMs });

/** Feeds a steady rate for `seconds`, stepping every tick. Returns everything the node served. */
function drive(node: NodeBase, rps: number, seconds: number, rng = new Rng(1), fromTick = 0): Served[] {
  const arrivals = new RateAccumulator();
  const served: Served[] = [];
  for (let tick = fromTick; tick < fromTick + secondsToTicks(seconds); tick++) {
    for (let i = arrivals.take(rps); i > 0; i--) node.accept(request(tick * TICK_MS), tick * TICK_MS);
    served.push(...node.step(tick, rng).served);
  }
  return served;
}

describe('NodeBase: config', () => {
  it('exposes the blueprint fields and defaults', () => {
    const node = new NodeBase({ id: 'app-1', type: 'app-server', workerThreads: 4, baseLatencyMs: 20, monthlyCost: 40 });
    expect(node.maxRPS).toBe(200);
    expect(node.errorRate).toBe(0.001);
    expect(node.queue.maxSize).toBe(200); // C x 1 s of work
    expect(node.monthlyCost).toBe(40);
    expect(node.bootMs).toBe(5_000);
    expect(node.health).toBe('healthy');
  });

  it('the default queue bound follows a live tier upgrade; an explicit one does not', () => {
    const auto = makeNode().node;
    auto.capacity.workers = 8; // S -> M
    auto.step(0, new Rng(1));
    expect(auto.queue.maxSize).toBe(400);

    const fixed = makeNode({ maxQueueSize: 50 }).node;
    fixed.capacity.workers = 8;
    fixed.step(0, new Rng(1));
    expect(fixed.queue.maxSize).toBe(50);
  });
});

describe('NodeBase: latency', () => {
  it('an idle node answers in exactly its service time, not a whole tick', () => {
    const { node } = makeNode();
    const r = request(0);
    node.accept(r, 0);
    expect(node.step(0, new Rng(1)).served).toEqual([{ request: r, exitMs: 20 }]);
  });

  it('keeps sub-tick arrival times: in at 1,040 ms, out at 1,060 ms', () => {
    const { node } = makeNode();
    const r = request(1_040);
    node.accept(r, 1_040);
    expect(node.step(20, new Rng(1)).served[0]?.exitMs).toBe(1_060);
  });

  it("Little's Law at the node: sojourn = L_q / C_eff + S within 2% at rho = 0.9", () => {
    const { node } = makeNode();
    const rng = new Rng(1);
    const arrivals = new RateAccumulator();
    const seen = new Map<number, { enterMs: number; ahead: number; cEff: number }>();
    let worst = 0;
    let checked = 0;
    for (let tick = 0; tick < secondsToTicks(60); tick++) {
      const nowMs = tick * TICK_MS;
      for (let i = arrivals.take(180); i > 0; i--) {
        const r = request(nowMs);
        const ahead = node.queue.depth;
        if (node.accept(r, nowMs)) seen.set(r.id, { enterMs: nowMs, ahead, cEff: node.effectiveRPS });
      }
      for (const { request: r, exitMs } of node.step(tick, rng).served) {
        const entry = seen.get(r.id);
        if (!entry || entry.enterMs < 10_000) continue; // skip the rho warm-up
        const predicted = (entry.ahead / entry.cEff) * 1000 + 20;
        worst = Math.max(worst, Math.abs(exitMs - entry.enterMs - predicted) / predicted);
        checked++;
      }
    }
    expect(node.rho).toBeCloseTo(0.9, 4);
    expect(checked).toBeGreaterThan(5_000);
    expect(worst).toBeLessThan(0.02);
  });

  it('thermal throttle at 0.5 halves throughput', () => {
    const { node } = makeNode({ degradationCurve: { knee: 0.8, kappa: 0 }, maxQueueSize: 1e9 });
    node.throttle = 0.5;
    expect(drive(node, 400, 10)).toHaveLength(1_000);
  });
});

describe('NodeBase: backpressure and health', () => {
  it('level 0.1: the Legacy Counter fills its 50-slot queue at about 0:50 and logs QUEUE_FULL', () => {
    const { node, events } = makeNode({ workerThreads: 1, baseLatencyMs: 500, maxQueueSize: 50, degradationCurve: { knee: 0.8, kappa: 0 } });
    drive(node, 3, 60);
    const full = events.filter((e) => e.code === 'QUEUE_FULL');
    expect((full[0]?.tick ?? 0) / 20).toBeGreaterThanOrEqual(48);
    expect((full[0]?.tick ?? 0) / 20).toBeLessThanOrEqual(51);
    expect(full[0]?.fields).toMatchObject({ count: 1, max: 50 });
    expect(node.queue.depth).toBeLessThanOrEqual(50);
  });

  it('health follows rho: healthy below 0.70, hot to 0.85, critical above', () => {
    expect([0.69, 0.7, 0.85, 0.851].map(healthFor)).toEqual(['healthy', 'hot', 'hot', 'critical']);
    const { node, events } = makeNode();
    drive(node, 100, 5);
    expect(node.health).toBe('healthy');
    drive(node, 160, 5, new Rng(1), 100);
    expect(node.health).toBe('hot');
    drive(node, 190, 5, new Rng(1), 200);
    expect(node.health).toBe('critical');
    expect(events.filter((e) => e.code === 'HEALTH_CHANGE').map((e) => e.fields.to)).toEqual(['hot', 'critical']);
  });
});

describe('NodeBase: death and resources', () => {
  it('a crash drops the queue as 503s, refuses traffic, then boots empty after bootMs', () => {
    const { node, codes } = makeNode();
    const queued = [request(0, 50), request(0, 50)];
    for (const r of queued) node.accept(r, 0);

    const dropped = node.crash(10);
    expect(dropped).toEqual(queued);
    expect(queued.map((r) => r.status)).toEqual([Status.Unavailable, Status.Unavailable]);
    expect(queued[0]?.doneMs).toBe(500);
    expect(node.health).toBe('dead');
    expect(node.accept(request(600), 600)).toBe(false);
    expect(node.step(109, new Rng(1)).served).toEqual([]); // still booting at 5,450 ms
    expect(node.alive).toBe(false);

    node.step(110, new Rng(1)); // 5,000 ms after the crash
    expect(node.alive).toBe(true);
    expect(node.queue.depth).toBe(0);
    expect(node.rho).toBe(0);
    expect(codes()).toEqual(['NODE_DOWN', 'NODE_UP']);
  });

  it('a memory leak ends in an OOM crash, and the reboot clears memory', () => {
    const { node, codes } = makeNode({ workerThreads: 1, baseLatencyMs: 1_000, maxQueueSize: 100, bootMs: 1_000 });
    node.memRatePerS = 0.25; // full in 4 s
    const waiting = request(0, 50); // 50 s of work at 1 RPS: still queued when memory runs out
    node.accept(waiting, 0);
    let droppedAt = -1;
    for (let tick = 0; tick < 200 && droppedAt < 0; tick++) if (node.step(tick, new Rng(1)).dropped.length > 0) droppedAt = tick;
    expect(droppedAt).toBeGreaterThanOrEqual(79); // 4 s at 0.0125 per tick, give or take one tick of float rounding
    expect(droppedAt).toBeLessThanOrEqual(80);
    expect(waiting.status).toBe(Status.Unavailable);
    expect(codes()).toContain('OOM');

    node.memRatePerS = 0;
    node.step(droppedAt + 20, new Rng(1));
    expect(node.alive).toBe(true);
    expect(node.mem).toBe(0);
  });

  it('reports DISK_FULL once when the disk fills', () => {
    const { node, codes } = makeNode();
    node.diskRatePerS = 0.5;
    for (let tick = 0; tick < 100; tick++) node.step(tick, new Rng(1));
    expect(node.diskFull).toBe(true);
    expect(codes().filter((code) => code === 'DISK_FULL')).toHaveLength(1);
    expect(node.alive).toBe(true);
  });
});

describe('NodeBase: zombies and errors', () => {
  const timedOutPair = (shedTimedOut: boolean) => {
    const { node } = makeNode({ shedTimedOut });
    const zombie = request(0, 4);
    const live = request(0, 4); // both fit in one tick's budget of 10
    node.accept(zombie, 0);
    node.accept(live, 0);
    zombie.expire(3_050);
    return { result: node.step(61, new Rng(1)), zombie, live };
  };

  it('a zombie still burns capacity and is not forwarded', () => {
    const { result, zombie, live } = timedOutPair(false);
    expect(result.zombieWeight).toBe(4);
    expect(result.served.map((s) => s.request)).toEqual([live]);
    expect(zombie.status).toBe(Status.Timeout);
  });

  it('with load shedding the zombie is discarded for free', () => {
    const { result, zombie, live } = timedOutPair(true);
    expect(result.zombieWeight).toBe(0);
    expect(result.shed).toEqual([zombie]);
    expect(result.served.map((s) => s.request)).toEqual([live]);
  });

  it('error injection fails its share of each bundle as 500 and conserves every request unit', () => {
    const { node } = makeNode({ workerThreads: 240, errorRate: 0.05 }); // C = 12,000
    const rng = new Rng('errors');
    let offered = 0;
    let ok = 0;
    let failed = 0;
    for (let tick = 0; tick < secondsToTicks(30); tick++) {
      for (let i = 0; i < 10; i++) offered += node.accept(request(tick * TICK_MS, 33.3), tick * TICK_MS) ? 33.3 : 0;
      const result = node.step(tick, rng);
      for (const { request: r } of result.served) ok += r.weight;
      for (const r of result.failed) {
        expect(r.status).toBe(Status.ServerError);
        failed += r.weight;
      }
    }
    expect(ok + failed + node.queue.depth).toBeCloseTo(offered, 4);
    expect(failed / (ok + failed)).toBeCloseTo(0.05, 2);
  });
});
