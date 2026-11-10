import type { Palette } from '../../canvas/Palette';
import { withAlpha } from '../../canvas/Palette';
import { secondsToTicks, ticksToSeconds } from '../../engine/core/Tick';
import type { Simulation } from '../../engine/index';
import { STAR_WINDOW_TICKS } from '../../engine/metrics/Sla';
import { waveRps } from '../../engine/nodes/ClientNode';
import type { ChaosEntry, LevelSpec } from '../../levels/schema/LevelSpec';
import { el } from '../dom';

/**
 * The Chaos Timeline Bar (blueprint 3.6): the traffic wave as a silhouette, chaos markers at their
 * time (the boss a skull with a "?" until it has fired once), a playhead, and red stripes along the
 * bottom for every 10-second window that broke the SLA.
 */

/** How much of the bar the silhouette may fill. */
const WAVE_HEIGHT = 0.8;

export class ChaosTimeline {
  readonly element: HTMLElement;
  private readonly canvas = el('canvas', { class: 'timeline-canvas' });
  private readonly markers: { entry: ChaosEntry; element: HTMLElement }[];
  private readonly boss: ChaosEntry | undefined;
  private revealed: boolean;

  constructor(private readonly level: LevelSpec, private readonly palette: Palette, bossSeen: boolean) {
    this.boss = level.chaos.find((entry) => entry.boss);
    this.revealed = bossSeen;
    this.markers = level.chaos.map((entry) => ({
      entry,
      element: el('span', { class: `timeline-marker${entry.boss ? ' boss' : ''}`, style: `left: ${(entry.at / level.durationS) * 100}%` }),
    }));
    this.element = el('div', { class: 'timeline' }, this.canvas, ...this.markers.map((marker) => marker.element));
    this.label();
  }

  get bossSeen(): boolean {
    return this.revealed;
  }

  /** Repaints for the run as it stands. */
  draw(sim: Simulation): void {
    const { level, canvas } = this;
    if (this.boss && !this.revealed && sim.tick >= secondsToTicks(this.boss.at)) {
      this.revealed = true;
      this.label();
    }
    const dpr = window.devicePixelRatio || 1;
    const [w, h] = [canvas.clientWidth, canvas.clientHeight];
    if (w === 0 || h === 0) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) [canvas.width, canvas.height] = [Math.round(w * dpr), Math.round(h * dpr)];
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // The wave, with every spike the player knows about folded in.
    const points = Array.from({ length: w + 1 }, (_, x) => this.rpsAt((x / w) * level.durationS));
    const peak = Math.max(1, ...points);
    ctx.beginPath();
    ctx.moveTo(0, h);
    points.forEach((rps, x) => ctx.lineTo(x, h - (rps / peak) * h * WAVE_HEIGHT));
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = withAlpha(this.palette.read, 0.18);
    ctx.fill();
    ctx.strokeStyle = withAlpha(this.palette.read, 0.6);
    ctx.lineWidth = 1;
    ctx.stroke();

    // Breach stripes along the bottom edge.
    const total = secondsToTicks(level.durationS);
    ctx.fillStyle = this.palette.error;
    for (const start of sim.sla.breaches) ctx.fillRect((start / total) * w, h - 4, (STAR_WINDOW_TICKS / total) * w, 4);

    // The playhead.
    const x = (sim.tick / total) * w;
    ctx.fillStyle = this.palette.ink;
    ctx.fillRect(x - 0.5, 0, 1, h);
    ctx.font = '11px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textBaseline = 'top';
    ctx.textAlign = x > w - 40 ? 'right' : 'left';
    ctx.fillText(`${Math.round(this.rpsAt(ticksToSeconds(sim.tick)))} RPS`, x + (x > w - 40 ? -4 : 4), 2);
  }

  /** The wave at `seconds`, times every spike that is no secret. */
  private rpsAt(seconds: number): number {
    let rps = waveRps(this.level.wave, seconds);
    for (const entry of this.level.chaos) {
      const known = !entry.boss || this.revealed;
      const live = seconds >= entry.at && seconds < entry.at + entry.durationS;
      if (known && live && (entry.type === 'trafficSpike' || entry.type === 'mixShift')) rps *= entry.multiplier ?? 1;
    }
    return rps;
  }

  private label(): void {
    for (const { entry, element } of this.markers) {
      const hidden = entry.boss && !this.revealed;
      element.textContent = entry.boss ? (hidden ? '☠?' : '☠') : '⚡';
      element.title = hidden ? `${clock(entry.at)}  ·  ?` : `${clock(entry.at)}  ·  ${entry.label}  ·  ${entry.durationS} s`;
    }
  }
}

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
