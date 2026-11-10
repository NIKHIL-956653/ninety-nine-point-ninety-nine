import { secondsToTicks, ticksToSeconds } from '../../engine/core/Tick';
import type { Verdict } from '../../engine/index';
import { STAR_WINDOW_TICKS } from '../../engine/metrics/Sla';
import type { LevelSpec } from '../../levels/schema/LevelSpec';
import { clock, el, formatMs, formatPercent } from '../dom';

/**
 * The verdict screen (blueprint 3.7, the Phase 3 cut): pass or fail, the stars, every SLA line with
 * its number against the target, the breach stripes on a strip of the run, and the bill. Retry, Next, Map.
 */

export interface PostMortemActions {
  retry(): void;
  next?: () => void;
  map(): void;
}

export class PostMortem {
  readonly element: HTMLElement;

  constructor(level: LevelSpec, verdict: Verdict, breaches: readonly number[], actions: PostMortemActions) {
    const { sla } = level;
    const line = (label: string, value: string, ok: boolean): HTMLElement => el('div', { class: `card-line${ok ? '' : ' breach'}` }, el('span', {}, label), el('b', {}, value));
    const headline = verdict.pass ? 'PASS' : verdict.meltdownTick === undefined ? 'FAIL' : `MELTDOWN at ${clock(ticksToSeconds(verdict.meltdownTick))}`;
    const stars = el('div', { class: 'card-stars' }, '★'.repeat(verdict.stars) + '☆'.repeat(3 - verdict.stars));

    const strip = el('div', { class: 'strip' });
    const total = secondsToTicks(level.durationS);
    for (const start of breaches) strip.append(el('i', { class: 'strip-breach', style: `left: ${(start / total) * 100}%; width: ${(STAR_WINDOW_TICKS / total) * 100}%` }));
    if (verdict.meltdownTick !== undefined) strip.append(el('i', { class: 'strip-end', style: `left: ${(verdict.meltdownTick / total) * 100}%` }));

    const retry = el('button', { class: 'btn big', type: 'button' }, 'Retry');
    const next = el('button', { class: 'btn primary big', type: 'button', hidden: !(verdict.pass && actions.next) }, 'Next');
    const map = el('button', { class: 'btn big', type: 'button' }, 'Map');
    retry.addEventListener('click', actions.retry);
    next.addEventListener('click', () => actions.next?.());
    map.addEventListener('click', actions.map);

    this.element = el(
      'div',
      { class: 'screen-dim' },
      el(
        'section',
        { class: `card verdict ${verdict.pass ? 'pass' : 'fail'}` },
        el('div', { class: 'card-kicker' }, `Level ${level.id}  ·  ${level.title}`),
        el('h1', { class: 'card-title' }, headline),
        stars,
        el(
          'div',
          { class: 'card-lines' },
          line(`p${Math.round(sla.latency.percentile * 100)} latency`, `${formatMs(verdict.latencyMs)}  /  ≤ ${formatMs(sla.latency.maxMs)}`, !verdict.failed.includes('latency')),
          line('Availability', `${formatPercent(verdict.availability)}  /  ≥ ${formatPercent(sla.availability, 1)}`, !verdict.failed.includes('availability')),
          line('Bill', `$${verdict.bill.toFixed(0)}  /  ≤ $${sla.budget}`, !verdict.failed.includes('budget')),
          ...(sla.integrity ? [line('Integrity', verdict.failed.includes('integrity') ? 'broken' : 'intact', !verdict.failed.includes('integrity'))] : []),
          line('Error budget', verdict.errorBudgetLeft >= 0 ? `${Math.floor(verdict.errorBudgetLeft)} left` : `overspent by ${Math.ceil(-verdict.errorBudgetLeft)}`, verdict.errorBudgetLeft >= 0),
          line('10 s windows breached', String(verdict.breachedWindows), verdict.breachedWindows === 0),
        ),
        strip,
        el('div', { class: 'card-actions' }, map, retry, next),
      ),
    );
  }
}
