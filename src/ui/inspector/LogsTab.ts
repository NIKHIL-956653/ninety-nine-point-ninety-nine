import { ticksToSeconds } from '../../engine/core/Tick';
import { describeEvent } from '../../engine/metrics/LogEvents';
import { clock, el } from '../dom';
import type { NodeView, Tab } from './Inspector';

/** Logs (blueprint 3.5): this node's structured events, newest first. Identical lines in a row collapse into one with a count. */

const SHOWN = 40;

export class LogsTab implements Tab {
  readonly title = 'Logs';
  readonly element = el('div', { class: 'tab logs' });
  private painted = '';

  render({ id, sim }: NodeView): void {
    const mine = sim.events.filter((event) => event.nodeId === id);
    const key = `${id}:${mine.length}:${sim.events.length === 0 ? 'empty' : ''}`;
    if (key === this.painted) return;
    this.painted = key;

    const lines: { at: number; level: string; text: string; count: number }[] = [];
    for (const event of mine) {
      const text = `${event.code}  ${describeEvent(event)}`;
      const last = lines[lines.length - 1];
      if (last && last.text === text) last.count++;
      else lines.push({ at: event.tick, level: event.level, text, count: 1 });
    }
    this.element.replaceChildren(
      ...(lines.length === 0 ? [el('p', { class: 'inspector-note' }, '—')] : []),
      ...lines
        .slice(-SHOWN)
        .reverse()
        .map((line) => el('div', { class: `log ${line.level}` }, el('span', { class: 'log-time' }, clock(ticksToSeconds(line.at))), el('span', { class: 'log-text' }, line.text), line.count > 1 && el('span', { class: 'log-count' }, `×${line.count}`))),
    );
  }
}
