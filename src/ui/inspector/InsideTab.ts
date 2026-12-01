import { type Palette, readPalette } from '../../canvas/Palette';
import { drawDbInternals, internalsHeight } from '../../canvas/views/DbInternalsView';
import { TICK_MS } from '../../engine/core/Tick';
import { SqlDbNode } from '../../engine/nodes/SqlDbNode';
import { el } from '../dom';
import type { NodeView, Tab } from './Inspector';

/**
 * Inside (blueprint, World 2): the zoom-in view of a node's workings. A database shows its tables
 * as row stacks with the seek beam of the last query; other nodes have nothing to show yet.
 * It animates on its own clock while it is on screen, so beams sweep between the Inspector's repaints.
 */
export class InsideTab implements Tab {
  readonly title = 'Inside';
  readonly element: HTMLElement;
  private readonly canvas = el('canvas', { class: 'inside-canvas' });
  private readonly note = el('p', { class: 'inspector-note' }, '—');
  private readonly palette: Palette;
  private view: NodeView | undefined;
  private frame = 0;

  constructor() {
    this.element = el('div', { class: 'tab' }, this.canvas, this.note);
    this.palette = readPalette();
    const tick = (nowMs: number): void => {
      this.frame = requestAnimationFrame(tick);
      if (this.element.isConnected) this.draw(nowMs);
    };
    this.frame = requestAnimationFrame(tick);
  }

  render(view: NodeView): void {
    this.view = view;
    const db = view.node instanceof SqlDbNode ? view.node : undefined;
    this.canvas.hidden = !db;
    this.note.hidden = !!db;
    if (db) this.draw(performance.now());
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
  }

  private draw(nowMs: number): void {
    const view = this.view;
    const db = view?.node instanceof SqlDbNode ? view.node : undefined;
    if (!view || !db) return;
    const width = this.canvas.clientWidth || 276;
    const height = internalsHeight(db);
    const dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== Math.round(width * dpr) || this.canvas.height !== Math.round(height * dpr)) {
      this.canvas.width = Math.round(width * dpr);
      this.canvas.height = Math.round(height * dpr);
      this.canvas.style.height = `${height}px`;
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    drawDbInternals(ctx, db, width, nowMs, view.sim.tick * TICK_MS, this.palette);
  }
}
