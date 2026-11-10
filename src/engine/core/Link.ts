import type { LinkSpec } from '../../levels/schema/LevelSpec';
import { TICK_MS } from './Tick';

/**
 * A wire (blueprint 2.1, 3.3): ℓ of latency plus a pipe of finite bandwidth in each direction.
 * Payload is transferred in arrival order, so a stream of 5 MB responses backs the pipe up and
 * every particle behind them waits. Utilization is what the wire bar and the SLA read.
 */

/** One-way latency of a wire inside one data center. */
export const LOCAL_LINK_MS = 2;
/** A local wire carries a gigabit a second unless the level says otherwise. */
export const LOCAL_BANDWIDTH_MBPS = 1000;
/** Utilization smoothing: about a second. */
const UTIL_ALPHA = 0.1;

/** A FIFO pipe: payload goes through one byte at a time, in the order it was offered. */
class Pipe {
  private busyUntilMs = 0;
  private usedMs = 0;

  /** Starts `transferMs` of payload at `departMs` (or when the pipe frees up); returns when its last byte is through. */
  transfer(departMs: number, transferMs: number): number {
    this.busyUntilMs = Math.max(this.busyUntilMs, departMs) + transferMs;
    this.usedMs += transferMs;
    return this.busyUntilMs;
  }

  /** Transfer time offered this tick, as a share of the tick. Over 1 means the pipe is backing up. */
  sample(): number {
    const used = this.usedMs / TICK_MS;
    this.usedMs = 0;
    return used;
  }
}

export class Link {
  readonly from: string;
  readonly to: string;
  latencyMs: number;
  readonly bandwidthMbps: number;
  tls: boolean;
  /** A tap carries no traffic: it is a sink's view of the node it hangs off (a log, a sniffer). */
  readonly tap: boolean;
  /** Smoothed share of the pipe in use, the busier direction, 0..1+. */
  utilization = 0;
  private readonly pipes = [new Pipe(), new Pipe()];

  constructor(spec: LinkSpec) {
    this.from = spec.from;
    this.to = spec.to;
    this.latencyMs = spec.latencyMs ?? LOCAL_LINK_MS;
    this.bandwidthMbps = spec.bandwidthMbps ?? LOCAL_BANDWIDTH_MBPS;
    this.tls = spec.tls ?? false;
    this.tap = spec.tap ?? false;
  }

  joins(a: string, b: string): boolean {
    return (this.from === a && this.to === b) || (this.from === b && this.to === a);
  }

  /** Arrival time of `bytes` sent at `departMs` in direction `forward` (from → to) or back. */
  transit(forward: boolean, bytes: number, departMs: number): number {
    const pipe = this.pipes[forward ? 0 : 1];
    const transferMs = (bytes * 8) / (this.bandwidthMbps * 1000);
    return (pipe ? pipe.transfer(departMs, transferMs) : departMs + transferMs) + this.latencyMs;
  }

  /** Pure version: how long `bytes` would take on an idle wire. */
  transitMs(bytes = 0): number {
    return this.latencyMs + (bytes * 8) / (this.bandwidthMbps * 1000);
  }

  /** Once per tick: folds this tick's transfers into the utilization. */
  endTick(): void {
    const used = Math.max(...this.pipes.map((pipe) => pipe.sample()));
    this.utilization += UTIL_ALPHA * (used - this.utilization);
  }
}
