/**
 * A node's input queue (blueprint 2.1): bounded, weighted, FIFO or priority. Depth is in request
 * units, not particles. A particle is served by consuming its weight from the per-tick budget,
 * across ticks if need be, so capacity is exact rather than quantized to whole particles.
 */

export interface Work {
  /** Request units this particle carries. */
  readonly weight: number;
  /** Higher is served first in 'priority' mode. Ignored in 'fifo'. Default 0. */
  readonly priority?: number;
  /** True once the client has given up on it (504) while it still sits here. */
  zombie?: boolean;
}

export type QueueMode = 'fifo' | 'priority';

export interface WorkQueueOptions {
  /** Admission bound, in request units. */
  maxSize: number;
  mode?: QueueMode;
  /** Load shedding: discard zombies on pop for free instead of serving them. */
  shedTimedOut?: boolean;
}

export interface Completion<T> {
  readonly item: T;
  /** Point within the tick, in (0, 1], at which its last unit was served. */
  readonly at: number;
  /** Work units it cost: its weight, unless offered with an explicit amount. */
  readonly work: number;
}

export interface ProcessResult<T> {
  completed: Completion<T>[];
  /** Zombies discarded without consuming budget. */
  shed: T[];
  /** Request units consumed this tick. */
  served: number;
}

interface Entry<T> { item: T; work: number; remaining: number; rank: number; seq: number }

/** Service order: higher rank first, then arrival order. In 'fifo' every rank is 0. */
const before = <T>(a: Entry<T>, b: Entry<T>): boolean => a.rank > b.rank || (a.rank === b.rank && a.seq < b.seq);

export class WorkQueue<T extends Work> {
  maxSize: number;
  shedTimedOut: boolean;
  readonly mode: QueueMode;

  /** Binary heap of waiting particles, ordered by before(). */
  private readonly heap: Entry<T>[] = [];
  /** The particle in service. Never preempted, even by a higher priority arrival. */
  private current: Entry<T> | undefined;
  private units = 0;
  private seq = 0;

  constructor(options: WorkQueueOptions) {
    this.maxSize = options.maxSize;
    this.mode = options.mode ?? 'fifo';
    this.shedTimedOut = options.shedTimedOut ?? false;
  }

  /** L_q: work units waiting, including the unserved remainder of the particle in service. */
  get depth(): number {
    return this.units;
  }

  get length(): number {
    return this.heap.length + (this.current ? 1 : 0);
  }

  /** Admission control. False means the caller must reject the particle (503). `work` defaults to its weight. */
  offer(item: T, work = item.weight): boolean {
    if (!(work > 0)) throw new RangeError(`Work must be > 0 (got ${work})`);
    if (this.units + work > this.maxSize) return false;
    const rank = this.mode === 'priority' ? (item.priority ?? 0) : 0;
    this.push({ item, work, remaining: work, rank, seq: this.seq++ });
    this.units += work;
    return true;
  }

  /** Spends one tick's budget (request units) in service order. */
  process(budget: number): ProcessResult<T> {
    const completed: Completion<T>[] = [];
    const shed: T[] = [];
    let left = budget;
    while (left > 0) {
      const entry = (this.current ??= this.pop());
      if (!entry) break;
      if (this.shedTimedOut && entry.item.zombie) {
        this.units -= entry.remaining;
        this.current = undefined;
        shed.push(entry.item);
        continue;
      }
      const take = Math.min(entry.remaining, left);
      entry.remaining -= take;
      left -= take;
      this.units -= take;
      if (entry.remaining === 0) {
        this.current = undefined;
        completed.push({ item: entry.item, at: (budget - left) / budget, work: entry.work });
      }
    }
    if (this.length === 0) this.units = 0; // drop float drift whenever the queue runs dry
    return { completed, shed, served: budget - left };
  }

  /** Empties the queue in service order. When a node dies, the caller fails each one as 503. */
  drain(): T[] {
    const items: T[] = [];
    for (let entry = this.current ?? this.pop(); entry; entry = this.pop()) items.push(entry.item);
    this.current = undefined;
    this.units = 0;
    return items;
  }

  private push(entry: Entry<T>): void {
    let i = this.heap.length;
    while (i > 0) {
      const up = (i - 1) >> 1;
      const parent = this.heap[up];
      if (!parent || !before(entry, parent)) break;
      this.heap[i] = parent;
      i = up;
    }
    this.heap[i] = entry;
  }

  private pop(): Entry<T> | undefined {
    const top = this.heap[0];
    const moved = this.heap.pop();
    if (!moved || this.heap.length === 0) return top;
    let i = 0;
    for (;;) {
      let down = 2 * i + 1;
      let child = this.heap[down];
      const right = this.heap[down + 1];
      if (child && right && before(right, child)) child = this.heap[++down];
      if (!child || !before(child, moved)) break;
      this.heap[i] = child;
      i = down;
    }
    this.heap[i] = moved;
    return top;
  }
}
