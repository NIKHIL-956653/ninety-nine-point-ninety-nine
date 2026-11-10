import type { Simulation } from '../engine/core/Simulation';
import type { Topology } from '../engine/core/Topology';
import { type Bounds, Camera, type Inset } from './Camera';
import './GlyphsFrontDoor';
import { GridLayer } from './GridLayer';
import { HealthFx } from './HealthFx';
import { type BoardHooks, Interaction } from './Interaction';
import { Layers } from './Layers';
import { NodeLayer } from './NodeLayer';
import type { Palette } from './Palette';
import { ParticleLayer } from './ParticleLayer';
import { SpriteAtlas } from './SpriteAtlas';
import { WireLayer } from './WireLayer';

/**
 * The board as one thing to draw: the three canvases and every layer on them (blueprint 3.10).
 * It reads the simulation and never changes it; edits go out through the interaction hooks.
 */

/** The board in world units: 160 x 90 grid cells. */
export const BOARD: Bounds = { minX: 0, minY: 0, maxX: 3840, maxY: 2160 };
/** What the HUD covers at the edges (blueprint 3.5): the dock, the drawer, the timeline, the strip and the controls. */
const HUD_INSET: Inset = { left: 156, right: 324, top: 80, bottom: 176 };
/** The opening view never zooms in past this, however few cards there are. */
const OPENING_ZOOM = 1.2;

export class BoardView {
  readonly camera = new Camera(BOARD);
  readonly interaction: Interaction;
  private readonly layers: Layers;
  private readonly grid: GridLayer;
  private readonly wires = new WireLayer();
  private readonly fx = new HealthFx();
  private readonly nodes: NodeLayer;
  private readonly particles: ParticleLayer;
  /** The visual clock: real time x speed, frozen while paused. Particles and effects run on it. */
  private now = 0;
  private drawnView = -1;
  private drawnWire = -1;
  private fitted = false;

  constructor(element: HTMLElement, private readonly palette: Palette, hooks: BoardHooks, private readonly topology: () => Topology) {
    this.layers = new Layers(element);
    this.grid = new GridLayer(palette);
    this.nodes = new NodeLayer(palette, this.fx);
    this.particles = new ParticleLayer(new SpriteAtlas(palette, this.layers.dpr), this.wires);
    this.interaction = new Interaction(element, this.camera, this.wires, hooks);
    this.layers.onResize((width, height, dpr) => {
      this.camera.resize(width, height);
      if (!this.fitted) this.fit();
      this.particles.atlas = new SpriteAtlas(palette, dpr);
    });
  }

  /** Frames every card on the board. */
  fit(): void {
    const places = [...this.topology().positions.values()];
    if (places.length === 0 || this.camera.viewW === 0) return;
    const [xs, ys] = [places.map((place) => place.x), places.map((place) => place.y)];
    const dock = document.querySelector<HTMLElement>('#hud-toolbox')?.hidden ? 24 : HUD_INSET.left;
    const inset = this.camera.viewW >= 900 ? { ...HUD_INSET, left: dock } : { left: 0, right: 0, top: HUD_INSET.top, bottom: HUD_INSET.bottom };
    this.camera.fit(0, { minX: Math.min(...xs) - 150, minY: Math.min(...ys) - 110, maxX: Math.max(...xs) + 150, maxY: Math.max(...ys) + 110 }, inset);
    const centre = { x: inset.left + (this.camera.viewW - inset.left - inset.right) / 2, y: inset.top + (this.camera.viewH - inset.top - inset.bottom) / 2 };
    if (this.camera.zoom > OPENING_ZOOM) this.camera.zoomAt(centre.x, centre.y, OPENING_ZOOM / this.camera.zoom);
    this.fitted = true;
  }

  /** After each engine tick: turns what the tick did into particles, wire load and wire tint. */
  ingest(sim: Simulation, tickStartMs: number): void {
    this.wires.sync(sim.topology);
    this.wires.note(sim);
    this.particles.ingest(sim, tickStartMs, this.now);
  }

  get liveParticles(): number {
    return this.particles.pool.live;
  }

  /** Drops every particle, as when a run starts or the board is rebuilt. */
  reset(): void {
    this.particles.clear();
  }

  /** Every animation frame. `visualDt` is how far the visual clock moved. */
  render(sim: Simulation, visualDt: number): void {
    this.now += visualDt;
    const { camera, layers, wires, now, palette } = this;
    const { dpr, ctx } = layers;
    wires.sync(sim.topology);
    const anyDead = [...sim.topology.nodes.values()].some((node) => !node.alive);
    if (camera.version !== this.drawnView || wires.dirty || anyDead || this.interaction.selectedWire !== this.drawnWire) {
      // The static layer repaints only when the view or the wires changed, or while a death wave is spreading.
      this.grid.draw(ctx.static, camera, dpr);
      const cutOff = wires.cutOff(sim.topology, (id) => this.fx.waveRadius(id, now));
      wires.draw(ctx.static, camera, dpr, palette, sim.topology, cutOff, this.interaction.selectedWire);
      this.drawnView = camera.version;
      this.drawnWire = this.interaction.selectedWire;
    }
    layers.clear('particles');
    wires.drawFlow(ctx.particles, camera, dpr, palette, now);
    this.particles.draw(ctx.particles, camera, dpr, now);
    this.nodes.draw(ctx.nodes, camera, dpr, sim.topology, this.interaction, { now, dt: visualDt, ember: (x, y) => this.particles.ember(x, y, now) });
  }

  dispose(): void {
    this.interaction.dispose();
    this.layers.dispose();
  }
}
