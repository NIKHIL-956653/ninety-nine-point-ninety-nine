import type { LevelSpec } from '../../levels/schema/LevelSpec';
import { counterLimit, counterName } from '../counters';
import { el, formatMs, formatPercent } from '../dom';

/** The card a level opens with: its name, the two-line brief, and the contract as numbers. One button. */
export class LevelIntro {
  readonly element: HTMLElement;

  constructor(level: LevelSpec, onStart: () => void) {
    const { sla } = level;
    const lines = [
      [`p${Math.round(sla.latency.percentile * 100)} latency`, `≤ ${formatMs(sla.latency.maxMs)}`],
      ['Availability', `≥ ${formatPercent(sla.availability, 1)}`],
      ['Bill', `≤ $${sla.budget}/mo`],
      ...Object.entries(sla.integrity ?? {}).map(([name, limit]) => [counterName(name), counterLimit(name, limit)]),
      ...(sla.endpoints ? [['Endpoints', `${sla.endpoints.length} routed`]] : []),
    ];
    const start = el('button', { class: 'btn primary big', type: 'button' }, 'Open the board');
    start.addEventListener('click', onStart);
    this.element = el(
      'div',
      { class: 'screen-dim' },
      el(
        'section',
        { class: 'card intro' },
        el('div', { class: 'card-kicker' }, `Level ${level.id}  ·  ${Math.round(level.durationS / 60)}:${String(level.durationS % 60).padStart(2, '0')}`),
        el('h1', { class: 'card-title' }, level.title),
        el('p', { class: 'card-brief' }, level.brief[0], el('br'), level.brief[1]),
        el('div', { class: 'card-lines' }, ...lines.map(([label, value]) => el('div', { class: 'card-line' }, el('span', {}, label), el('b', {}, value)))),
        start,
      ),
    );
  }
}
