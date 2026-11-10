import { SINKS, type Topology } from '../engine/core/Topology';
import type { NodeBase } from '../engine/nodes/NodeBase';
import { tracePath, wireCurve } from './Bezier';
import type { Camera } from './Camera';
import { type HealthFx, type Stress, stressColour } from './HealthFx';
import { drawInternals, internalName } from './Internals';
import type { Interaction } from './Interaction';
import { CARD_H, CARD_RADIUS, CARD_W, PORT_RADIUS, drawGlyph, inPort, nodeName, outPort } from './NodeGlyphs';
import { type Palette, withAlpha } from './Palette';

/** Node cards (blueprint 3.4): glyph, name, tier badge, a utilization ring and a queue bar, drawn every frame. */

/** Below this zoom the text is dropped: it would be under the 12 px floor anyway. */
const TEXT_ZOOM = 0.55;
const RING_R = 17;
const IDLE: Stress = { load: 0, scale: 1, dx: 0, bloom: 0, embers: 0 };

export interface NodeFrame {
  /** Visual ms now, and since the previous frame. */
  now: number;
  dt: number;
  /** Called once per ember a burning node throws. */
  ember(x: number, y: number): void;
}

export class NodeLayer {
  constructor(private readonly palette: Palette, private readonly fx: HealthFx) {}

  draw(ctx: CanvasRenderingContext2D, camera: Camera, dpr: number, topology: Topology, interaction: Interaction, frame: NodeFrame): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    camera.apply(ctx, dpr);
    const text = camera.zoom >= TEXT_ZOOM;
    this.fx.retain(new Set(topology.nodes.keys()));

    for (const [id, place] of topology.positions) {
      const node = topology.nodes.get(id);
      const stress = node ? this.fx.update(id, node.rho, node.alive, frame.now, frame.dt) : IDLE;
      for (let i = 0; i < stress.embers; i++) frame.ember(place.x, place.y);
      const type = node?.type ?? 'client';
      this.card(ctx, place.x + stress.dx, place.y, type, node, stress, interaction.selected === id);
      this.ports(ctx, place.x, place.y, type, interaction.hover === id);
      if (text) this.caption(ctx, place.x, place.y, place.label ?? internalName(node) ?? nodeName(type), node);
    }
    this.dragWire(ctx, topology, interaction);
  }

  private card(ctx: CanvasRenderingContext2D, x: number, y: number, type: string, node: NodeBase | undefined, stress: Stress, selected: boolean): void {
    const { palette } = this;
    const dead = node?.alive === false;
    const [w, h] = [CARD_W * stress.scale, CARD_H * stress.scale];
    if (stress.bloom > 0) {
      const glow = ctx.createRadialGradient(x, y, CARD_H / 2, x, y, CARD_W);
      glow.addColorStop(0, withAlpha(palette.error, 0.45 * stress.bloom));
      glow.addColorStop(1, withAlpha(palette.error, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(x - CARD_W, y - CARD_W, 2 * CARD_W, 2 * CARD_W);
    }
    ctx.beginPath();
    ctx.roundRect(x - w / 2, y - h / 2, w, h, CARD_RADIUS);
    ctx.fillStyle = palette.panel;
    ctx.fill();
    ctx.lineWidth = selected ? 2.5 : 1.25;
    ctx.strokeStyle = selected ? palette.ink : dead ? withAlpha(palette.stale, 0.5) : palette.grid;
    ctx.stroke();

    const ink = dead ? withAlpha(palette.stale, 0.55) : palette.ink;
    const glyphX = node ? x - 20 : x;
    drawGlyph(ctx, type, glyphX, node ? y - 4 : y, node ? 9 : 16, ink);
    if (!node) return;

    // Utilization ring: an arc from 12 o'clock, green below 70%, amber to 85%, red above.
    const colour = stressColour(stress.load, palette.hit, palette.write, palette.error);
    ctx.lineWidth = 3;
    ctx.strokeStyle = withAlpha(palette.inkDim, 0.25);
    ctx.beginPath();
    ctx.arc(glyphX, y - 4, RING_R, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = colour;
    ctx.beginPath();
    ctx.arc(glyphX, y - 4, RING_R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, stress.load));
    ctx.stroke();

    // Queue bar: fills toward the tick at maxQueueSize, amber then red.
    const fill = node.queue.maxSize > 0 ? Math.min(1, node.queue.depth / node.queue.maxSize) : 0;
    const [barX, barTop, barH] = [x + 30, y - 22, 44];
    ctx.fillStyle = withAlpha(palette.inkDim, 0.2);
    ctx.fillRect(barX, barTop, 7, barH);
    ctx.fillStyle = fill >= 0.95 ? palette.error : fill > 0.5 ? palette.write : palette.read;
    ctx.fillRect(barX, barTop + barH * (1 - fill), 7, barH * fill);
    ctx.fillStyle = palette.ink;
    ctx.fillRect(barX - 2, barTop - 1, 11, 1.5);
    if (!dead) drawInternals(ctx, node, x, y, palette);

    if (dead) {
      // Crack lines across a dead card.
      ctx.strokeStyle = withAlpha(palette.stale, 0.8);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x - 40, y - 26);
      ctx.lineTo(x - 12, y - 2);
      ctx.lineTo(x - 22, y + 8);
      ctx.lineTo(x + 6, y + 28);
      ctx.moveTo(x - 12, y - 2);
      ctx.lineTo(x + 14, y - 10);
      ctx.stroke();
    }
  }

  private ports(ctx: CanvasRenderingContext2D, x: number, y: number, type: string, hot: boolean): void {
    const dots = [type === 'client' ? undefined : inPort(x, y), SINKS.has(type) ? undefined : outPort(x, y)];
    for (const port of dots) {
      if (!port) continue;
      ctx.beginPath();
      ctx.arc(port.x, port.y, PORT_RADIUS + (hot ? 1.5 : 0), 0, Math.PI * 2);
      ctx.fillStyle = this.palette.bg;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = hot ? this.palette.ink : this.palette.inkDim;
      ctx.stroke();
    }
  }

  private caption(ctx: CanvasRenderingContext2D, x: number, y: number, name: string, node: NodeBase | undefined): void {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = '12px Inter, system-ui, sans-serif';
    ctx.fillStyle = node?.alive === false ? this.palette.inkDim : this.palette.ink;
    ctx.fillText(name, x, y + CARD_H / 2 + 6);
    if (!node) return;
    ctx.font = '12px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillStyle = this.palette.inkDim;
    ctx.fillText(node.alive ? `${Math.round(node.rho * 100)}%` : 'down', x - 20, y + 15);
    const tier = 'tier' in node && typeof node.tier === 'string' ? node.tier : '';
    if (tier) ctx.fillText(tier, x + 12, y - 28);
  }

  /** The wire being dragged out of a port: green when the drop would be legal, red when not. */
  private dragWire(ctx: CanvasRenderingContext2D, topology: Topology, interaction: Interaction): void {
    const drag = interaction.drag;
    const from = drag && topology.positions.get(drag.from);
    if (!drag || !from) return;
    ctx.beginPath();
    tracePath(ctx, wireCurve(outPort(from.x, from.y), drag));
    ctx.lineWidth = 2.5;
    ctx.setLineDash(drag.ok === undefined ? [6, 6] : []);
    ctx.strokeStyle = drag.ok === undefined ? this.palette.inkDim : drag.ok ? this.palette.hit : this.palette.error;
    ctx.stroke();
    ctx.setLineDash([]);
  }
}
