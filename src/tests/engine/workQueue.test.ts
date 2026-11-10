import { describe, expect, it } from 'vitest';
import { type Work, WorkQueue } from '../../engine/queue/WorkQueue';

interface Job extends Work {
  id: string;
}

const job = (id: string, weight = 1, extra: Partial<Job> = {}): Job => ({ id, weight, ...extra });
const ids = (jobs: readonly Job[]): string[] => jobs.map((j) => j.id);

describe('WorkQueue', () => {
  it('admits up to maxSize in request units and rejects the particle that would overflow', () => {
    const queue = new WorkQueue<Job>({ maxSize: 10 });
    expect(queue.offer(job('a', 6))).toBe(true);
    expect(queue.offer(job('b', 5))).toBe(false);
    expect(queue.offer(job('c', 4))).toBe(true);
    expect(queue.depth).toBe(10);
    expect(queue.length).toBe(2);
  });

  it('refuses work with no weight', () => {
    const queue = new WorkQueue<Job>({ maxSize: 10 });
    expect(() => queue.offer(job('zero', 0))).toThrow(RangeError);
  });

  it('serves FIFO and carries a partly served particle across ticks', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100 });
    for (const id of ['a', 'b', 'c']) queue.offer(job(id, 4));

    const first = queue.process(6); // all of a, half of b
    expect(ids(first.completed.map((c) => c.item))).toEqual(['a']);
    expect(first.completed[0]?.at).toBeCloseTo(4 / 6, 12);
    expect(first.served).toBe(6);
    expect(queue.depth).toBe(6);

    const second = queue.process(6); // rest of b, all of c
    expect(ids(second.completed.map((c) => c.item))).toEqual(['b', 'c']);
    expect(second.completed.map((c) => c.at)).toEqual([2 / 6, 1]);
    expect(queue.depth).toBe(0);
  });

  it('leaves unused budget unspent when the queue runs dry', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100 });
    queue.offer(job('a', 2));
    expect(queue.process(10).served).toBe(2);
    expect(queue.process(10)).toEqual({ completed: [], shed: [], served: 0 });
  });

  it('priority mode serves higher priority first, FIFO within a priority', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100, mode: 'priority' });
    queue.offer(job('n1'));
    queue.offer(job('h1', 1, { priority: 1 }));
    queue.offer(job('n2'));
    queue.offer(job('h2', 1, { priority: 1 }));
    queue.offer(job('n3'));
    expect(ids(queue.process(5).completed.map((c) => c.item))).toEqual(['h1', 'h2', 'n1', 'n2', 'n3']);
  });

  it('fifo mode ignores priority', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100 });
    queue.offer(job('first'));
    queue.offer(job('vip', 1, { priority: 9 }));
    expect(ids(queue.process(2).completed.map((c) => c.item))).toEqual(['first', 'vip']);
  });

  it('never preempts the particle in service', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100, mode: 'priority' });
    queue.offer(job('big', 10));
    queue.process(4);
    queue.offer(job('vip', 1, { priority: 5 }));
    expect(ids(queue.process(7).completed.map((c) => c.item))).toEqual(['big', 'vip']);
  });

  it('zombies burn capacity by default', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100 });
    queue.offer(job('zombie', 5, { zombie: true }));
    queue.offer(job('live', 5));
    const result = queue.process(5);
    expect(ids(result.completed.map((c) => c.item))).toEqual(['zombie']);
    expect(result.shed).toEqual([]);
    expect(queue.depth).toBe(5);
  });

  it('with load shedding, zombies are discarded on pop for free', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100, shedTimedOut: true });
    queue.offer(job('zombie', 5, { zombie: true }));
    queue.offer(job('live', 5));
    const result = queue.process(5);
    expect(ids(result.shed)).toEqual(['zombie']);
    expect(ids(result.completed.map((c) => c.item))).toEqual(['live']);
    expect(result.served).toBe(5);
    expect(queue.depth).toBe(0);
  });

  it('sheds a particle that times out while partly served', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100, shedTimedOut: true });
    const slow = job('slow', 10);
    queue.offer(slow);
    queue.process(4);
    slow.zombie = true;
    const result = queue.process(4);
    expect(ids(result.shed)).toEqual(['slow']);
    expect(result.served).toBe(0);
    expect(queue.depth).toBe(0);
  });

  it('drain empties the queue in service order, in-service particle first', () => {
    const queue = new WorkQueue<Job>({ maxSize: 100, mode: 'priority' });
    queue.offer(job('serving', 10));
    queue.process(1);
    queue.offer(job('normal'));
    queue.offer(job('vip', 1, { priority: 1 }));
    expect(ids(queue.drain())).toEqual(['serving', 'vip', 'normal']);
    expect(queue.depth).toBe(0);
    expect(queue.length).toBe(0);
  });

  it('keeps service order across many interleaved pushes and pops', () => {
    const queue = new WorkQueue<Job>({ maxSize: 10_000, mode: 'priority' });
    const served: Job[] = [];
    for (let i = 0; i < 500; i++) {
      queue.offer(job(`j${i}`, 1, { priority: (i * 7) % 5 }));
      if (i % 3 === 0) served.push(...queue.process(1).completed.map((c) => c.item));
    }
    served.push(...queue.process(1_000).completed.map((c) => c.item));
    expect(served).toHaveLength(500);
    expect(new Set(ids(served)).size).toBe(500);
    // The final drain holds only waiting particles, so it must be sorted by priority, then arrival.
    const tail = served.slice(167);
    const sorted = [...tail].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || Number(a.id.slice(1)) - Number(b.id.slice(1)));
    expect(ids(tail)).toEqual(ids(sorted));
  });
});
