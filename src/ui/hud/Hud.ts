import type { EventBus } from '../../app/EventBus';
import type { Palette } from '../../canvas/Palette';
import type { Simulation } from '../../engine/index';
import type { LevelSpec } from '../../levels/schema/LevelSpec';
import { el, formatMs, formatPercent } from '../dom';
import { BurnMeter } from './BurnMeter';
import { Controls } from './Controls';
import { SlaCard } from './SlaCard';
import { ChaosTimeline } from '../timeline/ChaosTimeline';
import { Toolbox } from '../toolbox/Toolbox';
import { Sparkline } from './Sparkline';

/**
 * The live HUD for one level (blueprint 3.5): the telemetry strip (throughput, latency,
 * availability, burn), the SLA card, and the run controls. It reads telemetry; it changes nothing.
 */

/** HUD panels repaint at most this often; the board itself still draws every frame. */
const REFRESH_MS = 100;

const mount = (id: string): HTMLElement => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`index.html is missing #${id}`);
  return element;
};

export class Hud {
  private readonly throughput: Sparkline;
  private readonly latency: Sparkline;
  private readonly availability: Sparkline;
  private readonly burn: BurnMeter;
  private readonly card: SlaCard;
  private readonly timeline: ChaosTimeline;
  private slaHeight = 0;
  private readonly toolbox: Toolbox;
  private readonly mounts = [mount('hud-telemetry'), mount('hud-sla'), mount('hud-controls'), mount('hud-timeline'), mount('hud-toolbox')];
  private sim: Simulation | undefined;
  private lastPaint = 0;

  constructor(private readonly level: LevelSpec, bus: EventBus, private readonly palette: Palette, bossSeen: boolean) {
    const { sla } = level;
    this.throughput = new Sparkline({ title: 'Throughput', stacked: true, floor: 4, format: ([ok = 0, bounced = 0, failed = 0]) => `${Math.round(ok)} ok · ${Math.round(bounced + failed)} lost  RPS` });
    this.latency = new Sparkline({ title: 'p50 / p95 / p99', limit: sla.latency.maxMs, format: (v) => v.map((ms) => formatMs(ms)).join(' / ') });
    this.availability = new Sparkline({ title: 'Availability, last 5 s', limit: sla.availability, range: [0, 1], format: ([a = 1]) => formatPercent(a, 1) });
    this.burn = new BurnMeter(sla.budget, palette.write);
    this.card = new SlaCard(level);
    this.timeline = new ChaosTimeline(level, palette, bossSeen);
    this.toolbox = new Toolbox(level, bus, palette);
    const [telemetry, slaMount, controls, timeline, toolbox] = this.mounts;
    telemetry?.replaceChildren(el('div', { class: 'telemetry' }, this.throughput.element, this.latency.element, this.availability.element, this.burn.element));
    slaMount?.replaceChildren(this.card.element);
    controls?.replaceChildren(new Controls(bus, level.durationS).element);
    timeline?.replaceChildren(this.timeline.element);
    toolbox?.replaceChildren(this.toolbox.element);
    if (toolbox) toolbox.hidden = level.toolbox.nodes.length === 0; // nothing to place: no dock
    bus.on('verdict', (verdict) => this.card.showVerdict(verdict));
    bus.on('phase', (phase) => phase === 'build' && this.card.showVerdict(undefined));
  }

  /** Points every panel at a fresh run. */
  bind(sim: Simulation): void {
    const { hud } = sim.telemetry;
    const { palette } = this;
    this.sim = sim;
    this.throughput.bind([
      { series: hud.okRps, colour: palette.hit },
      { series: hud.clientErrorRps, colour: palette.clientErr },
      { series: hud.failedRps, colour: palette.error },
    ]);
    this.latency.bind([
      { series: hud.p50, colour: palette.inkDim },
      { series: hud.p95, colour: palette.read },
      { series: hud.p99, colour: palette.ink },
    ]);
    this.availability.bind([{ series: hud.availability, colour: palette.hit }]);
    this.burn.bind(sim);
    this.lastPaint = 0;
  }

  /** Call every frame with the real time; the panels repaint at their own slower rate. */
  update(realMs: number): void {
    const { sim } = this;
    if (!sim || realMs - this.lastPaint < REFRESH_MS) return;
    this.lastPaint = realMs;
    this.throughput.draw();
    this.latency.draw();
    this.availability.draw();
    this.latency.alarm = sim.telemetry.hud.p99.last > this.level.sla.latency.maxMs;
    this.availability.alarm = sim.telemetry.recentAvailability < this.level.sla.availability;
    this.burn.update(sim);
    this.card.update(sim);
    this.timeline.draw(sim);
    const slaHeight = this.mounts[1]?.offsetHeight ?? 0;
    if (slaHeight > 0 && slaHeight !== this.slaHeight) document.documentElement.style.setProperty('--sla-h', `${(this.slaHeight = slaHeight)}px`);
  }

  /** The boss has shown itself (or the level was replayed by someone who has seen it). */
  get bossSeen(): boolean {
    return this.timeline.bossSeen;
  }

  dispose(): void {
    this.toolbox.dispose();
    for (const element of this.mounts) element.replaceChildren();
  }
}
