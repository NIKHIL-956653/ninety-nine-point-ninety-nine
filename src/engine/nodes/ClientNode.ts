import type { MixEntry, WaveSpec } from '../../levels/schema/WaveSpec';
import type { Routing } from '../core/HopRouter';
import { DEFAULT_TIMEOUT_MS, Request } from '../core/Request';
import { type Rng, sampleRank } from '../core/Rng';
import { TICK_MS, perTick, ticksToSeconds } from '../core/Tick';
import { ClientRouting, type FrontDoorConfig } from './ClientRouting';
import { type Reconfigurable, assignKnobs } from './Knobs';
import { Shared } from './NodeFactory';
import { cumulative, pick, waveRps } from './WaveMath';

export { waveRps } from './WaveMath';

/** The Traffic Source (blueprint 2.1): turns the level's wave into request particles and enforces the client timeout. */

/** Visible particles per second are capped; above this each particle carries more than one request. */
export const V_MAX = 300;

export interface ClientConfig {
  id: string;
  /** Share of the level's wave this source emits. Default 1. */
  share?: number;
  /** How long it waits for an answer before giving up with a 504. Default 3000. */
  timeoutMs?: number;
  /** The dataset its requests address: `count` keys with Zipf(s) popularity, or an explicit weight per key (surnames A to Z). */
  keys?: { count: number; s?: number } | { weights: number[] };
  /** How many people are behind it: browser caches and sessions are per user. Default 1. */
  users?: number;
  frontDoor?: FrontDoorConfig;
  /** An attacker: it sends nothing of its own, only `rps` bots a second drawn from what the sinks feeding it have stolen. */
  attacker?: { counter: string; rps: number; mix: MixEntry };
  /** Its own request mix instead of the wave's (an admin script writing straight to the database). Shares must sum to 1. */
  mix?: MixEntry[];
}

/** A chaos window on this source: a rate multiplier, and optionally a replacement mix or a boost to some keys. */
interface Window {
  fromTick: number;
  toTick: number;
  factor: number;
  mix?: MixEntry[];
  keys?: Float64Array;
}

export class ClientNode implements Routing, Reconfigurable {
  readonly id: string;
  readonly type = 'client';
  readonly answers = false;
  timeoutMs: number;
  readonly users: number;
  readonly frontDoor: ClientRouting;
  readonly attacker: { counter: string; rps: number; mix: MixEntry } | undefined;
  private readonly wave: WaveSpec;
  /** Stolen credentials or hostnames not yet used, in request units. */
  stolen = 0;
  private readonly share: number;
  private readonly weights: number[] | undefined;
  private readonly keys: Float64Array | undefined;
  private readonly windows: Window[] = [];
  /** Fraction of a particle carried into the next tick, so none is lost to rounding. */
  private carry = 0;
  /** Requests still waiting for an answer, oldest first. */
  private waiting: Request[] = [];
  private head = 0;

  constructor(config: ClientConfig, wave: WaveSpec, shared = new Shared(), wires: () => readonly string[] = () => []) {
    this.wave = config.mix ? { ...wave, mix: config.mix } : wave;
    const shares = this.wave.mix.reduce((sum, entry) => sum + entry.share, 0);
    if (this.wave.mix.length === 0 || Math.abs(shares - 1) > 1e-6) throw new RangeError(`Client ${config.id}: mix shares must sum to 1 (got ${shares})`);
    this.id = config.id;
    this.users = config.users ?? 1;
    this.frontDoor = new ClientRouting(config.frontDoor ?? {}, shared, wires);
    this.attacker = config.attacker;
    this.share = config.attacker ? 0 : (config.share ?? 1);
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const { keys } = config;
    this.weights = keys && ('weights' in keys ? keys.weights : Array.from({ length: keys.count }, (_, i) => (i + 1) ** -(keys.s ?? 1)));
    this.keys = this.weights && cumulative(this.weights);
  }

  /** Chaos: multiplies this source's rate for ticks in [fromTick, toTick), optionally with a different request mix. */
  multiply(fromTick: number, toTick: number, factor: number, mix?: MixEntry[]): void {
    this.windows.push({ fromTick, toTick, factor, ...(mix && { mix }) });
  }

  /** Chaos: for the window, requests for keys `firstKey..lastKey` arrive `factor` times as often. The total rate rises to match. */
  surgeKeys(fromTick: number, toTick: number, firstKey: number, lastKey: number, factor: number): void {
    if (!this.weights) return;
    const boosted = this.weights.map((weight, i) => (i + 1 >= firstKey && i + 1 <= lastKey ? weight * factor : weight));
    const total = (weights: number[]): number => weights.reduce((sum, weight) => sum + weight, 0);
    this.windows.push({ fromTick, toTick, factor: total(boosted) / total(this.weights), keys: cumulative(boosted) });
  }

  /** Requests per second at this tick, after any active chaos windows. */
  rateAt(tick: number): number {
    let rate = waveRps(this.wave, ticksToSeconds(tick)) * this.share;
    for (const w of this.windows) if (tick >= w.fromTick && tick < w.toTick) rate *= w.factor;
    return rate;
  }

  route(request: Request, targets: readonly string[]): string | undefined {
    return this.frontDoor.route(request, targets);
  }
  resume(request: Request, atMs: number): string | undefined {
    return this.frontDoor.resume(request, atMs);
  }

  /** Live settings: the caches and where credentials travel. */
  reconfigure(patch: Record<string, unknown>): void {
    assignKnobs(this.frontDoor, patch, ['browserCache', 'osCache', 'credentialsIn', 'patchForPartial']);
  }

  /** A sink hands over what it copied. Bots follow. */
  steal(weight: number): void {
    this.stolen += weight;
  }

  /**
   * This tick's new requests. Particles leave at an even pace, each stamped with its exact
   * birth time inside the tick, and carry weight = λ / min(λ, V_MAX) requests.
   */
  spawn(tick: number, rng: Rng, nextId: () => number): Request[] {
    if (this.attacker) return this.bots(tick, nextId);
    const lambda = this.rateAt(tick);
    if (!(lambda > 0)) return [];
    const active = this.windows.filter((w) => tick >= w.fromTick && tick < w.toTick);
    const mix = active.filter((w) => w.mix).at(-1)?.mix ?? this.wave.mix;
    const keys = active.filter((w) => w.keys).at(-1)?.keys ?? this.keys;
    const particlesPerTick = perTick(Math.min(lambda, V_MAX));
    const weight = perTick(lambda) / particlesPerTick;
    const carried = this.carry;
    this.carry += particlesPerTick;
    const count = Math.floor(this.carry);
    this.carry -= count;

    const born: Request[] = [];
    for (let n = 1; n <= count; n++) {
      const entry = pick(mix, rng);
      const bornMs = (tick + (n - carried) / particlesPerTick) * TICK_MS;
      const key = keys && sampleRank(keys, rng.next());
      const user = this.users > 1 ? Math.floor(rng.next() * this.users) : 0;
      const request = new Request({ id: nextId(), kind: entry.kind, weight, bornMs, timeoutMs: this.timeoutMs, key, user, mix: entry });
      this.frontDoor.prepare(request);
      born.push(request);
    }
    this.waiting.push(...born);
    return born;
  }

  /** Bots, one request each, as fast as the attacker's rate allows while there is stolen material to use. */
  private bots(tick: number, nextId: () => number): Request[] {
    if (!this.attacker || this.stolen < 1) return [];
    const count = Math.min(Math.floor(this.stolen), Math.max(1, Math.round(perTick(this.attacker.rps))));
    this.stolen -= count;
    const born = Array.from({ length: count }, (_, n) => {
      const bornMs = (tick + n / count) * TICK_MS;
      return new Request({ id: nextId(), kind: 'bot', weight: 1, bornMs, timeoutMs: this.timeoutMs, mix: this.attacker?.mix });
    });
    this.waiting.push(...born);
    return born;
  }

  /**
   * Gives up on every request older than its timeout: each becomes a 504, and a zombie if a node
   * still holds it. Returns the ones that timed out on this call.
   */
  expire(nowMs: number): Request[] {
    const timedOut: Request[] = [];
    for (let oldest = this.waiting[this.head]; oldest; oldest = this.waiting[++this.head]) {
      // Born in order with one timeout: if the oldest unanswered one is not due, nothing younger is.
      if (!oldest.terminal && nowMs - oldest.bornMs <= oldest.timeoutMs) break;
      if (oldest.expire(nowMs)) timedOut.push(oldest);
    }
    if (this.head > 1024) {
      this.waiting = this.waiting.slice(this.head);
      this.head = 0;
    }
    return timedOut;
  }
}
