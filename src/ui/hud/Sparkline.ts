import type { Series } from '../../engine/metrics/Telemetry';
import { el } from '../dom';

/** One live telemetry panel (blueprint 3.5): a title, a current value, and the last 60 seconds as lines or stacked areas. */

/** Ticks shown: 60 seconds. */
const WINDOW = 1200;

export interface Trace {
  series: Series;
  colour: string;
}

export interface SparklineOptions {
  title: string;
  /** Stack the traces as filled areas (throughput by outcome) instead of drawing separate lines. */
  stacked?: boolean;
  /** A flat reference line: the SLA target or the budget. */
  limit?: number;
  /** The y axis never tops out below this. */
  floor?: number;
  /** Fixed y range, for shares that live between 0 and 1. */
  range?: [number, number];
  /** Text for the headline value, from the newest sample of each trace. */
  format(latest: number[]): string;
}

export class Sparkline {
  readonly element: HTMLElement;
  private traces: Trace[] = [];
  private readonly value = el('span', { class: 'spark-value' });
  private readonly canvas = el('canvas', { class: 'spark-canvas' });

  constructor(private readonly options: SparklineOptions) {
    this.element = el('div', { class: 'spark' }, el('div', { class: 'spark-head' }, el('span', { class: 'spark-title' }, options.title), this.value), this.canvas);
  }

  /** Points the panel at a run's series. */
  bind(traces: Trace[]): void {
    this.traces = traces;
  }

  /** Marks the headline as breaching (red) or not. */
  set alarm(on: boolean) {
    this.value.classList.toggle('alarm', on);
  }

  draw(): void {
    const { canvas, options, traces } = this;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const [width, height] = [Math.round(canvas.clientWidth * dpr), Math.round(canvas.clientHeight * dpr)];
    if (canvas.width !== width || canvas.height !== height) [canvas.width, canvas.height] = [width, height];
    const ctx = canvas.getContext('2d');
    if (!ctx || width === 0) return;
    ctx.clearRect(0, 0, width, height);
    this.value.textContent = options.format(traces.map((trace) => trace.series.last));

    // One column per device pixel; each column takes the peak of the ticks it covers, so a one-tick spike still shows.
    const length = traces[0]?.series.length ?? 0;
    const first = Math.max(0, length - WINDOW);
    const columns = traces.map(({ series }) => {
      const peaks = new Float32Array(width).fill(Number.NaN);
      for (let i = first; i < length; i++) {
        const column = Math.min(width - 1, Math.floor(((i - length + WINDOW) / WINDOW) * width));
        const [seen, value] = [peaks[column] ?? Number.NaN, series.at(i)];
        peaks[column] = Number.isNaN(seen) ? value : Math.max(seen, value);
      }
      // A column no tick landed in (wide panels) repeats its neighbour; before the first sample the line sits at zero.
      for (let x = 0, held = 0; x < width; x++) held = peaks[x] = Number.isNaN(peaks[x] ?? Number.NaN) ? held : (peaks[x] ?? 0);
      return peaks;
    });
    if (options.stacked) for (let t = 1; t < columns.length; t++) columns[t]?.forEach((v, x, own) => (own[x] = v + (columns[t - 1]?.[x] ?? 0)));

    const [low, fixedHigh] = options.range ?? [0, undefined];
    const peak = Math.max(options.floor ?? 0, (options.limit ?? 0) * 1.25, ...columns.map((c) => c.reduce((m, v) => Math.max(m, v), 0)));
    const high = fixedHigh ?? (peak > 0 ? peak * 1.1 : 1);
    const y = (v: number): number => height - ((Math.min(high, Math.max(low, v)) - low) / (high - low)) * (height - 2 * dpr) - dpr;

    for (let t = columns.length - 1; t >= 0; t--) {
      const column = columns[t];
      const colour = traces[t]?.colour ?? '#fff';
      if (!column) continue;
      ctx.beginPath();
      column.forEach((v, x) => (x === 0 ? ctx.moveTo(x, y(v)) : ctx.lineTo(x, y(v))));
      if (options.stacked) {
        ctx.lineTo(width, height);
        ctx.lineTo(0, height);
        ctx.fillStyle = colour;
        ctx.fill();
      } else {
        ctx.lineWidth = 1.5 * dpr;
        ctx.strokeStyle = colour;
        ctx.stroke();
      }
    }
    if (options.limit !== undefined) {
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.lineWidth = dpr;
      ctx.strokeStyle = 'rgba(230, 237, 247, 0.55)';
      ctx.beginPath();
      ctx.moveTo(0, y(options.limit));
      ctx.lineTo(width, y(options.limit));
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }
}
