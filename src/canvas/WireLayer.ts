import type { Simulation } from '../engine/core/Simulation';
import type { Topology } from '../engine/core/Topology';
import { type Curve, tracePath, wireCurve } from './Bezier';
import type { Camera } from './Camera';
import { inPort, outPort } from './NodeGlyphs';
import { type Palette, mix, withAlpha } from './Palette';

/** Wires (blueprint 3.3): 2 px at rest, up to 6 px with load, tinted by what their traffic is turning into, dashed grey when severed. */

export interface Wire {
  from: string;
  to: string;
  curve: Curve;
  latencyMs: number;
  tls: boolean; // encrypted in transit: drawn inside a sheath
  tap: boolean; // a sink's tap: dashed and dim, no flow
  load: number; // 0..1: smoothed traffic over what the far node can serve, or over the wire's own bandwidth
  recent: number[]; // outcomes of the last particles this wire carried: 0 answered, 1 bounced (4xx), 2 failed
}

const [REMEMBER, LOAD_ALPHA] = [20, 0.2];
const wireKey = (from: string, to: string): string => `${from}>${to}`;
const share = (wire: Wire, outcome: number): number => wire.recent.filter((o) => o === outcome).length / REMEMBER;

export class WireLayer {
  wires: Wire[] = [];
  /** Something visible changed since the last draw(): the static layer needs repainting. */
  dirty = true;
  private readonly index = new Map<string, number>();
  private version = -1;
  private source: Topology | undefined;
  private look = '';

  /** Index of the wire from `from` to `to`, or -1. */
  indexOf(from: string, to: string): number {
    return this.index.get(wireKey(from, to)) ?? -1;
  }

  /** Rebuilds geometry after any topology change, keeping each surviving wire's state. */
  sync(topology: Topology): void {
    if (topology === this.source && topology.version === this.version) return; // a rebuilt board is a new topology, whatever its version
    this.source = topology;
    this.version = topology.version;
    const old = new Map(this.wires.map((wire) => [wireKey(wire.from, wire.to), wire]));
    this.wires = [];
    this.index.clear();
    for (const link of topology.links) {
      const [a, b] = [topology.positions.get(link.from), topology.positions.get(link.to)];
      if (!a || !b) continue;
      const kept = old.get(wireKey(link.from, link.to));
      const curve = wireCurve(outPort(a.x, a.y), inPort(b.x, b.y));
      this.index.set(wireKey(link.from, link.to), this.wires.length);
      this.wires.push({ from: link.from, to: link.to, curve, latencyMs: link.latencyMs, tls: link.tls, tap: link.tap, load: kept?.load ?? 0, recent: kept?.recent ?? [] });
    }
    this.dirty = true;
  }

  /** Once per tick: folds what the tick sent and how requests ended into each wire's load and tint. */
  note(sim: Simulation): void {
    const units = new Float64Array(this.wires.length);
    const remember = (index: number, outcome: number): void => {
      const recent = this.wires[index]?.recent;
      if (recent && recent.push(outcome) > REMEMBER) recent.shift();
    };
    for (const transit of sim.frame.sent) {
      if (transit.response) remember(this.indexOf(transit.to, transit.from), 0);
      else {
        const index = this.indexOf(transit.from, transit.to);
        if (index >= 0) units[index] = (units[index] ?? 0) + transit.request.weight;
      }
    }
    for (const { request, at, from } of sim.frame.ended) {
      const status = request.status ?? 0;
      if (from !== undefined && status >= 400) remember(this.indexOf(from, at), status >= 500 ? 2 : 1);
    }
    let look = '';
    this.wires.forEach((wire, i) => {
      const capacity = sim.topology.nodes.get(wire.to)?.maxRPS ?? Infinity;
      // The busier of two measures: requests against the receiving node's capacity, and bytes against the wire's own bandwidth.
      const pipe = sim.topology.link(wire.from, wire.to)?.utilization ?? 0;
      wire.load += LOAD_ALPHA * (Math.min(1, Math.max(((units[i] ?? 0) * 20) / capacity, pipe)) - wire.load);
      look += `${Math.round(wire.load * 8)}${Math.round(share(wire, 2) * 5)}${Math.round(share(wire, 1) * 5)}${sim.topology.nodes.get(wire.to)?.alive === false ? 'x' : ''}|`;
    });
    if (look !== this.look) this.dirty = true;
    this.look = look;
  }

  /** Wires a death wave has reached: those leaving a dead node or anything downstream of it, once the wave (radius in world units) has got that far. */
  cutOff(topology: Topology, radiusOf: (id: string) => number): Set<number> {
    const reached = new Set<number>();
    for (const [id, node] of topology.nodes) {
      const origin = topology.positions.get(id);
      if (node.alive || !origin) continue;
      const downstream = new Set([id]);
      for (const at of downstream) for (const next of topology.outgoing(at)) downstream.add(next);
      this.wires.forEach((wire, i) => {
        const [x, y] = wire.curve.points;
        if (downstream.has(wire.from) && Math.hypot(x - origin.x, y - origin.y) <= radiusOf(id)) reached.add(i);
      });
    }
    return reached;
  }

  /** Paints every wire onto the static layer, in world coordinates. `greyed`: indexes a death wave has reached; `selected` is drawn brighter. */
  draw(ctx: CanvasRenderingContext2D, camera: Camera, dpr: number, palette: Palette, topology: Topology, greyed: ReadonlySet<number>, selected = -1): void {
    camera.apply(ctx, dpr);
    ctx.lineCap = 'round';
    const base = mix(palette.inkDim, palette.bg, 0.4);
    this.wires.forEach((wire, i) => {
      const severed = topology.nodes.get(wire.to)?.alive === false || greyed.has(i);
      const tint = mix(mix(base, palette.clientErr, share(wire, 1) * 0.8), palette.error, share(wire, 2));
      ctx.beginPath();
      tracePath(ctx, wire.curve);
      ctx.setLineDash([]);
      if (wire.tap) return this.drawTap(ctx, palette, i === selected);
      const width = 2 + 4 * wire.load + (i === selected ? 2 : 0);
      if (wire.tls) { // the TLS sheath: a soft green tube around the wire
        ctx.lineWidth = width + 7;
        ctx.strokeStyle = withAlpha(palette.hit, 0.22);
        ctx.stroke();
      }
      ctx.setLineDash(severed ? [6, 8] : []);
      ctx.lineWidth = width;
      ctx.strokeStyle = severed ? withAlpha(palette.stale, 0.6) : i === selected ? palette.ink : tint;
      ctx.stroke();
    });
    ctx.setLineDash([]);
    this.dirty = false;
  }

  private drawTap(ctx: CanvasRenderingContext2D, palette: Palette, selected: boolean): void {
    [ctx.lineWidth, ctx.strokeStyle] = [selected ? 2 : 1, withAlpha(palette.bot, selected ? 0.9 : 0.45)];
    ctx.setLineDash([2, 6]);
    ctx.stroke();
  }

  /** A slow moving dash on quiet wires, so direction is readable even with no traffic. Drawn every frame, on the particle layer. */
  drawFlow(ctx: CanvasRenderingContext2D, camera: Camera, dpr: number, palette: Palette, nowMs: number): void {
    camera.apply(ctx, dpr);
    ctx.setLineDash([3, 15]);
    ctx.lineDashOffset = -(nowMs / 45) % 18;
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = withAlpha(palette.ink, 0.45);
    ctx.beginPath();
    for (const wire of this.wires) if (wire.load < 0.04 && !wire.tap) tracePath(ctx, wire.curve);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }
}
