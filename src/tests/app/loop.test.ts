import { describe, expect, it } from 'vitest';
import { ActionLog } from '../../app/ActionLog';
import { EventBus } from '../../app/EventBus';
import { type Clock, GameLoop } from '../../app/GameLoop';

/** A clock the test advances by hand, one animation frame at a time. */
function fakeClock() {
  let time = 0;
  let pending: ((time: number) => void) | undefined;
  const clock: Clock = {
    now: () => time,
    request: (callback) => ((pending = callback), 1),
    cancel: () => (pending = undefined),
  };
  const frame = (ms: number) => {
    time += ms;
    const run = pending;
    pending = undefined;
    run?.(time);
  };
  return { clock, frame, waiting: () => pending !== undefined };
}

function bench() {
  const { clock, frame, waiting } = fakeClock();
  const seen = { ticks: 0, frames: 0, visual: 0 };
  const loop = new GameLoop({ tick: () => seen.ticks++, render: (dt) => ((seen.frames += 1), (seen.visual += dt)) }, clock);
  loop.paused = false;
  loop.ticking = true;
  loop.start();
  return { loop, frame, seen, waiting };
}

describe('GameLoop', () => {
  it('runs 20 ticks per second of real time, however the frames fall', () => {
    const { frame, seen } = bench();
    for (let i = 0; i < 50; i++) frame(20);
    expect(seen.ticks).toBe(20);
    expect(seen.frames).toBe(50);
    for (const ms of [7, 33, 21, 90, 49]) frame(ms);
    expect(seen.ticks).toBe(24); // 1,200 ms in all
  });

  it('fast-forward runs 2x and 4x the ticks, and the visual clock keeps pace', () => {
    const { loop, frame, seen } = bench();
    loop.speed = 4;
    for (let i = 0; i < 50; i++) frame(20);
    expect(seen.ticks).toBe(80);
    expect(seen.visual).toBeCloseTo(4000, 6);
  });

  it('paused: frames keep drawing, no ticks run, the visual clock stands still', () => {
    const { loop, frame, seen } = bench();
    loop.paused = true;
    for (let i = 0; i < 30; i++) frame(16);
    expect([seen.ticks, seen.frames, seen.visual]).toEqual([0, 30, 0]);
  });

  it('build phase: no ticks, but the visual clock runs so the board stays alive', () => {
    const { loop, frame, seen } = bench();
    loop.ticking = false;
    for (let i = 0; i < 30; i++) frame(16);
    expect(seen.ticks).toBe(0);
    expect(seen.visual).toBe(480);
  });

  it('a stalled tab does not trigger a burst of catch-up ticks', () => {
    const { frame, seen } = bench();
    frame(60_000);
    expect(seen.ticks).toBe(5); // capped at a 250 ms frame
  });

  it('stops asking for frames once stopped', () => {
    const { loop, frame, seen, waiting } = bench();
    frame(16);
    loop.stop();
    expect(waiting()).toBe(false);
    frame(16);
    expect(seen.frames).toBe(1);
  });
});

describe('EventBus', () => {
  it('delivers typed events to every subscriber until they unsubscribe', () => {
    const bus = new EventBus();
    const ticks: number[] = [];
    const off = bus.on('tick', (tick) => ticks.push(tick));
    bus.on('tick', (tick) => ticks.push(tick * 10));
    bus.emit('tick', 1);
    off();
    bus.emit('tick', 2);
    bus.emit('phase', 'run'); // nobody listening: fine
    expect(ticks).toEqual([1, 10, 20]);
  });
});

describe('ActionLog', () => {
  const act = (tick: number, nodeId = 'counter') => ({ tick, type: 'optimizeCode' as const, nodeId });

  it('keeps actions in tick order, stable within a tick', () => {
    const log = new ActionLog();
    for (const action of [act(40, 'a'), act(0, 'b'), act(40, 'c'), act(10, 'd')]) log.record(action);
    expect(log.actions.map((action) => action.nodeId)).toEqual(['b', 'd', 'a', 'c']);
  });

  it('a retry keeps the build phase and drops what was done mid-run', () => {
    const log = ActionLog.from([act(0), act(0), act(900)]);
    log.keepBuildPhase();
    expect(log.actions).toEqual([act(0), act(0)]);
  });

  it('forgets a removed node, and round-trips for replays', () => {
    const log = ActionLog.from([act(0, 'counter'), act(5, 'other')]);
    log.forget('counter');
    expect(ActionLog.from(log.toJSON()).actions).toEqual([act(5, 'other')]);
    expect(log.pop()).toEqual(act(5, 'other'));
    log.clear();
    expect(log.actions).toEqual([]);
  });
});
