import type { Action, BoardSpec, LevelSpec } from '../../levels/schema/LevelSpec';
import { ChaosInjector } from '../chaos/ChaosInjector';
import { Cost } from '../metrics/Cost';
import type { LogEvent } from '../metrics/LogEvents';
import { Sla, type Verdict } from '../metrics/Sla';
import { Telemetry } from '../metrics/Telemetry';
import { AppServerNode, type AppTier } from '../nodes/AppServerNode';
import { DnsAuthoritativeNode, DnsResolverNode } from '../nodes/DnsNodes';
import { type Moment, inspectTaps } from '../nodes/ExternalNodes';
import { isReconfigurable } from '../nodes/Knobs';
import type { LoadBalancerNode } from '../nodes/LoadBalancerNode';
import { SqlDbNode, type SqlTier } from '../nodes/SqlDbNode';
import { HopRouter, type Transit } from './HopRouter';
import type { Request } from './Request';
import { Rng } from './Rng';
import { TICK_MS, secondsToTicks } from './Tick';
import { Topology } from './Topology';

/** One attempt at one level, headless: same level + attempt + actions = same run, tick for tick. */

export interface SimulationOptions {
  /** Seeds the run together with the level id. Default 1. */
  attempt?: number;
  /** The board to play. Default: the level's starting board. */
  board?: BoardSpec;
  /** Tick-stamped player actions, e.g. a reference solution or a replay. */
  actions?: readonly Action[];
}

/** A request reaching its final status: where it ended, and the node it had come from when that is known. */
export interface Ending {
  request: Request;
  at: string;
  from: string | undefined;
}

/** Integrity counter: wires still carrying plain HTTP. A level that requires TLS everywhere limits it to 0. */
export const PLAINTEXT_WIRES = 'plaintextWires';
/** Integrity gauge: the busiest any wire has been, in percent of its bandwidth. */
export const PEAK_WIRE_UTILIZATION = 'peakWireUtilization';

export class Simulation {
  readonly rng: Rng;
  readonly topology: Topology;
  readonly telemetry: Telemetry;
  readonly cost = new Cost();
  readonly sla: Sla;
  readonly router: HopRouter;
  readonly chaos: ChaosInjector;
  /** Every structured event the nodes and the chaos script emitted, in order. The Log Debugger's raw material. */
  readonly events: LogEvent[] = [];
  /** What the last tick did, for the canvas: every particle put on a wire, and every request that ended. */
  readonly frame: { sent: Transit[]; ended: Ending[] } = { sent: [], ended: [] };
  readonly endTick: number;
  /** The next tick to run. */
  tick = 0;
  private readonly actions: Action[] = [];
  private readonly timers: { tick: number; run: () => void }[] = [];
  private nextId = 0;
  private nextCopy = -1_000_000;

  constructor(readonly level: LevelSpec, options: SimulationOptions = {}) {
    this.rng = new Rng(`${level.id}#${options.attempt ?? 1}`);
    this.endTick = secondsToTicks(level.durationS);
    this.telemetry = new Telemetry(new Set(level.sla.endpoints));
    this.topology = Topology.fromBoard(options.board ?? level.board, level.wave, this.log);
    this.sla = new Sla(level.sla, this.telemetry, this.cost);
    this.router = new HopRouter(this.topology, {
      terminal: this.terminal,
      sent: (transit) => this.frame.sent.push(transit),
      accepted: (request, at, from, atMs) => this.tap('accept', request, at, atMs, from),
    });
    const at = (tick: number, run: () => void): void => void this.timers.push({ tick, run });
    this.chaos = new ChaosInjector(level.chaos, { topology: this.topology, ended: this.terminal, at }, this.log);
    for (const id of this.topology.nodes.keys()) this.cost.start(id, 0);
    for (const action of options.actions ?? []) this.schedule(action);
    this.countPlaintext();
    this.warmResolvers();
  }

  /** Caching resolvers start warm with the level's names (blueprint 1.1): the chain is for what they have not seen. */
  private warmResolvers(): void {
    const { nodes } = this.topology;
    const zones = new Map([...nodes].filter((entry): entry is [string, DnsAuthoritativeNode] => entry[1] instanceof DnsAuthoritativeNode));
    const hosts = this.level.wave.mix.flatMap((entry) => (entry.host ? [entry.host] : []));
    for (const id of this.topology.order) { // in wiring order, so each resolver's chain is known
      const node = nodes.get(id);
      if (node instanceof DnsResolverNode) node.warm(hosts, zones);
    }
  }

  /** The level has run its full length, or ended early in a Meltdown. */
  get done(): boolean { return this.tick >= this.endTick || this.sla.meltdownTick !== undefined; }

  /** Queues a player action for its tick. An action stamped in the past runs at the start of the next tick. */
  schedule(action: Action): void {
    const after = this.actions.findIndex((queued) => queued.tick > action.tick);
    this.actions.splice(after < 0 ? this.actions.length : after, 0, action);
  }

  /** One tick, in the blueprint's order: chaos, spawn, route, process, complete, telemetry. */
  step(): void {
    const tick = this.tick;
    const endMs = (tick + 1) * TICK_MS;
    const { clients, nodes } = this.topology;
    this.frame.sent.length = this.frame.ended.length = 0;

    this.chaos.apply(tick);
    for (const timer of this.timers.filter((t) => t.tick <= tick)) timer.run();
    this.timers.splice(0, this.timers.length, ...this.timers.filter((t) => t.tick > tick));
    for (let next = this.actions[0]; next && next.tick <= tick; next = this.actions[0]) {
      this.actions.shift();
      this.apply(next);
    }
    for (const client of clients.values()) {
      for (const request of client.spawn(tick, this.rng, () => this.nextId++)) {
        this.tap('spawn', request, client.id, request.bornMs);
        this.router.send(client.id, request, request.bornMs);
      }
    }
    // Upstream first: what one node finishes early in the tick can reach the next node inside the same tick.
    for (const id of this.topology.order) {
      const node = nodes.get(id);
      if (!node) continue;
      this.router.deliver(node, endMs);
      const result = node.step(tick, this.rng);
      for (const { request, exitMs } of result.served) this.router.send(id, request, exitMs);
      for (const { request, to } of result.spawned ?? []) this.router.sendTo(id, to, request, request.bornMs);
      for (const request of result.failed) this.terminal(request, id);
      for (const request of result.dropped) this.terminal(request, id);
    }
    this.router.returnResponses(endMs);
    for (const client of clients.values()) for (const request of client.expire(endMs)) this.terminal(request, client.id);

    let runRate = 0;
    for (const node of nodes.values()) runRate += node.monthlyCost;
    this.cost.accrue(runRate);
    this.topology.endTick();
    this.countPlaintext();
    this.telemetry.endTick(nodes.values(), runRate);
    this.sla.endTick(tick);
    this.tick++;
  }

  /** Runs to the end of the level, or to Meltdown, and returns the verdict. */
  run(): Verdict {
    while (!this.done) this.step();
    return this.verdict();
  }

  verdict(paused = false): Verdict { return this.sla.verdict(paused); }

  /** Performs an action right now, outside the schedule. The build phase uses this to preview a change on a board that is not running. */
  apply(action: Action): void {
    const node = this.topology.nodes.get(action.nodeId) ?? this.topology.clients.get(action.nodeId);
    if (action.type === 'reconfigure' && node && isReconfigurable(node)) node.reconfigure(action.patch);
    else if (action.type === 'optimizeCode' && node instanceof AppServerNode) node.optimizeCode();
    else if (action.type === 'addIndex' && node instanceof SqlDbNode) node.indexed = true;
    else if (action.type === 'setTier' && node instanceof SqlDbNode) node.setTier(action.tier as SqlTier, action.monthlyCost);
    else if (action.type === 'setTier' && node instanceof AppServerNode) {
      for (const request of node.setTier(action.tier as AppTier, action.monthlyCost, this.tick)) this.terminal(request, node.id);
    }
  }

  private countPlaintext(): void {
    const { links } = this.topology;
    this.telemetry.counters.set(PLAINTEXT_WIRES, links.filter((link) => !link.tls && !link.tap).length);
    const peak = Math.max(this.telemetry.counters.get(PEAK_WIRE_UTILIZATION) ?? 0, ...links.map((link) => Math.round(link.utilization * 100)));
    this.telemetry.counters.set(PEAK_WIRE_UTILIZATION, peak);
  }

  /** The sinks tapping `at` get a look at a request passing it; what they copy is counted, fed to their attacker, and flown over as a key. */
  private tap(moment: Moment, request: Request, at: string, atMs: number, from?: string): void {
    for (const copy of inspectTaps(this.topology, moment, request, at, atMs, from, () => this.nextCopy--)) {
      if (copy.counter) this.telemetry.count(copy.counter, copy.weight);
      this.frame.sent.push(copy.transit);
    }
  }

  /** Every event passes through here. Integrity events also feed the counters the SLA judges. */
  private readonly log = (event: LogEvent): void => {
    this.events.push(event);
    if (event.code === 'INTEGRITY') this.telemetry.count(String(event.fields.counter), Number(event.fields.count));
  };

  /** Every request passes through here exactly once, when it reaches its final status. Probes are not traffic; bots are counted, not scored. */
  private readonly terminal = (request: Request, at: string, from?: string): void => {
    if (request.kind === 'probe') return;
    if (request.via) (this.topology.nodes.get(request.via.balancer) as LoadBalancerNode | undefined)?.outcome(request, request.doneMs ?? 0);
    const client = this.topology.clients.get(at);
    this.tap('terminal', request, at, request.doneMs ?? 0);
    if (request.kind === 'bot') {
      if (request.status === 200 && client?.attacker) this.telemetry.count(client.attacker.counter, request.weight);
    } else if (!request.mix?.unscored) {
      this.telemetry.record(request);
      this.sla.record(request);
    }
    this.frame.ended.push({ request, at, from });
  };
}
