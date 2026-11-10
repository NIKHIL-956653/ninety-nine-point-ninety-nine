import { Request } from '../core/Request';
import { TICK_MS, msToTicks, secondsToTicks } from '../core/Tick';
import type { EventSink } from '../metrics/LogEvents';

/**
 * Health checks (blueprint 2.3). Active: every interval the balancer sends each server a weight-1
 * probe through its real queue, which passes only if the answer is back within the timeout, so an
 * overloaded server fails probes before it dies. Passive: the last 100 real answers per server;
 * more than half bad ejects it for a cooldown, then one request decides. The flapping guard holds
 * a server out for a minute after three state changes in a minute.
 */

export interface HealthConfig {
  /** Off: every wired server is treated as healthy, dead or not. */
  enabled: boolean;
  intervalMs: number;
  timeoutMs: number;
  /** Consecutive failed probes that eject a server from the pool. */
  unhealthyThreshold: number;
  /** Consecutive passed probes that bring it back. */
  healthyThreshold: number;
  /** Watch real traffic too. */
  passive: boolean;
  /** How long a passive ejection lasts before one request is let through to decide. */
  cooldownMs: number;
  flappingGuard: boolean;
}
export const DEFAULT_HEALTH: HealthConfig = {
  enabled: false, intervalMs: 5000, timeoutMs: 1000, unhealthyThreshold: 2, healthyThreshold: 2,
  passive: false, cooldownMs: 10_000, flappingGuard: true,
};
export const PASSIVE_WINDOW = 100;
const FLAP_CHANGES = 3;
const FLAP_WINDOW_TICKS = secondsToTicks(60);

/** A pool light: green, amber while probes are going the other way, red once ejected. */
export type PoolState = 'healthy' | 'probing' | 'ejected';

/** Per server: probe streaks; real outcomes (newest last); a passive ejection's cooldown end and half-open state; state-change ticks and a flapping hold's end. */
interface Member {
  ejected: boolean;
  fails: number;
  passes: number;
  recent: boolean[];
  cooldownUntil: number;
  halfOpen: boolean;
  changes: number[];
  heldUntil: number;
}

const member = (): Member => ({ ejected: false, fails: 0, passes: 0, recent: [], cooldownUntil: 0, halfOpen: false, changes: [], heldUntil: 0 });

export class HealthChecker {
  private readonly members = new Map<string, Member>();
  /** Probes sent and not yet answered: probe id to its target and deadline. */
  private readonly pending = new Map<number, { target: string; deadlineMs: number }>();
  private nextId = -1;
  private now = 0;

  constructor(private readonly owner: string, public config: HealthConfig, private readonly sink: EventSink = () => undefined) {}

  /** The servers traffic may be sent to right now. */
  healthy(targets: readonly string[]): string[] {
    if (!this.config.enabled) return [...targets];
    return targets.filter((id) => {
      const m = this.members.get(id);
      if (!m) return true;
      if (m.ejected && m.cooldownUntil > 0 && this.now >= m.cooldownUntil && this.now >= m.heldUntil) this.readmit(m, id, true);
      return !m.ejected;
    });
  }

  state(target: string): PoolState {
    const m = this.members.get(target);
    if (!this.config.enabled || !m) return 'healthy';
    if (m.ejected) return m.passes > 0 ? 'probing' : 'ejected';
    return m.fails > 0 || m.halfOpen ? 'probing' : 'healthy';
  }

  /** Once per tick: fails the probes that are overdue, and on the interval sends a new one to every server. */
  tick(tick: number, targets: readonly string[]): { request: Request; to: string }[] {
    this.now = tick;
    if (!this.config.enabled) return [];
    const nowMs = tick * TICK_MS;
    for (const [id, probe] of this.pending) {
      if (nowMs <= probe.deadlineMs) continue;
      this.pending.delete(id);
      this.record(probe.target, false, tick);
    }
    if (tick % msToTicks(this.config.intervalMs) !== 0) return [];
    return targets.map((to) => {
      // Negative ids: probes never collide with client requests.
      const request = new Request({ id: this.nextId--, kind: 'probe', weight: 1, bornMs: nowMs, timeoutMs: this.config.timeoutMs });
      this.pending.set(request.id, { target: to, deadlineMs: nowMs + this.config.timeoutMs });
      return { request, to };
    });
  }

  /** A probe's answer came back. It passes only if it beat its deadline. */
  answered(probe: Request, atMs: number): void {
    const sent = this.pending.get(probe.id);
    if (!sent) return; // already timed out
    this.pending.delete(probe.id);
    this.record(sent.target, atMs <= sent.deadlineMs, msToTicks(atMs));
  }

  /** A real request placed on `target` ended: passive checks read these. */
  outcome(target: string, passed: boolean, tick: number): void {
    if (!this.config.enabled || !this.config.passive) return;
    const m = this.members.get(target) ?? member();
    this.members.set(target, m);
    if (m.halfOpen) {
      m.halfOpen = false;
      if (!passed) this.change(m, target, true, tick, tick + msToTicks(this.config.cooldownMs));
      return;
    }
    m.recent.push(passed);
    if (m.recent.length > PASSIVE_WINDOW) m.recent.shift();
    const bad = m.recent.filter((ok) => !ok).length;
    if (!m.ejected && m.recent.length === PASSIVE_WINDOW && bad > PASSIVE_WINDOW / 2) this.change(m, target, true, tick, tick + msToTicks(this.config.cooldownMs));
  }

  private record(target: string, passed: boolean, tick: number): void {
    const m = this.members.get(target) ?? member();
    this.members.set(target, m);
    m.fails = passed ? 0 : m.fails + 1;
    m.passes = passed ? m.passes + 1 : 0;
    const eject = !m.ejected && m.fails >= this.config.unhealthyThreshold;
    const admit = m.ejected && m.passes >= this.config.healthyThreshold && tick >= m.heldUntil;
    if (eject) this.change(m, target, true, tick, 0);
    else if (admit) this.readmit(m, target, false, tick);
  }

  private readmit(m: Member, target: string, halfOpen: boolean, tick = this.now): void {
    this.change(m, target, false, tick, 0);
    m.halfOpen = halfOpen;
    m.recent.length = 0;
  }

  private change(m: Member, target: string, ejected: boolean, tick: number, cooldownUntil: number): void {
    m.ejected = ejected;
    m.passes = 0;
    m.cooldownUntil = cooldownUntil;
    m.changes = [...m.changes.filter((at) => tick - at < FLAP_WINDOW_TICKS), tick];
    if (this.config.flappingGuard && ejected && m.changes.length >= FLAP_CHANGES) m.heldUntil = tick + FLAP_WINDOW_TICKS;
    const to = ejected ? (m.heldUntil > tick ? 'held out of the pool: flapping' : 'ejected from the pool') : 'back in the pool';
    this.sink({ tick, nodeId: this.owner, level: ejected ? 'warn' : 'info', code: 'POOL_CHANGE', fields: { target, to } });
  }
}
