import type { Simulation, Verdict } from '../../engine/index';
import { AppServerNode } from '../../engine/nodes/AppServerNode';
import type { LevelSpec } from '../../levels/schema/LevelSpec';
import { counterLimit, counterName, counterValue } from '../counters';
import { el, formatMs, formatPercent } from '../dom';

/**
 * The SLA card (blueprint 3.5): the level's two-line brief, each hard target with its live value,
 * the error budget draining, and at the end the verdict. Collapsible.
 */

interface Row {
  element: HTMLElement;
  value: HTMLElement;
}

const row = (label: string, target: string): Row => {
  const value = el('span', { class: 'sla-value' });
  return { value, element: el('div', { class: 'sla-row' }, el('span', { class: 'sla-label' }, label), el('span', { class: 'sla-target' }, target), value) };
};

const setRow = (r: Row, text: string, ok: boolean): void => {
  r.value.textContent = text;
  r.element.classList.toggle('breach', !ok);
};

export class SlaCard {
  readonly element: HTMLElement;
  private readonly latency: Row;
  private readonly availability: Row;
  private readonly budget: Row;
  private readonly endpoints: Row | undefined;
  private readonly integrity: [name: string, limit: number, row: Row][];
  private readonly budgetBar = el('div', { class: 'sla-bar-fill' });
  private readonly budgetText = el('span', { class: 'sla-bar-text' });
  private readonly verdict = el('div', { class: 'sla-verdict' });

  constructor(private readonly level: LevelSpec) {
    const { latency, availability, budget } = level.sla;
    this.latency = row(`p${Math.round(latency.percentile * 100)} latency`, `≤ ${formatMs(latency.maxMs)}`);
    this.availability = row('Availability', `≥ ${formatPercent(availability, 1)}`);
    this.budget = row('Bill', `≤ $${budget}/mo`);
    this.endpoints = level.sla.endpoints && row('Endpoints routed', `all ${level.sla.endpoints.length}`);
    this.integrity = Object.entries(level.sla.integrity ?? {}).map(([name, limit]) => [name, limit, row(counterName(name), counterLimit(name, limit))]);
    const body = el(
      'div',
      { class: 'sla-body' },
      el('p', { class: 'sla-brief' }, level.brief[0], el('br'), level.brief[1]),
      ...(this.endpoints ? [this.endpoints.element] : []),
      this.latency.element,
      this.availability.element,
      ...this.integrity.map(([, , r]) => r.element),
      el('div', { class: 'sla-bar', title: 'Error budget: failures still allowed before the availability target breaks' }, this.budgetBar, this.budgetText),
      this.budget.element,
      this.verdict,
    );
    const head = el('button', { class: 'sla-head', type: 'button' }, `${level.id}  ${level.title}`);
    head.addEventListener('click', () => this.element.classList.toggle('collapsed'));
    this.element = el('div', { class: 'sla' }, head, body);
  }

  /** Refreshes every live value from the run as it stands. */
  update(sim: Simulation): void {
    const { sla } = this.level;
    const now = sim.verdict();
    setRow(this.latency, formatMs(now.latencyMs), now.latencyMs <= sla.latency.maxMs);
    setRow(this.availability, formatPercent(now.availability), now.availability >= sla.availability);
    setRow(this.budget, `$${now.bill.toFixed(0)}`, now.bill <= sla.budget);
    for (const [name, limit, r] of this.integrity) {
      const count = sim.telemetry.counters.get(name) ?? 0;
      setRow(r, counterValue(name, count), count <= limit);
    }
    if (this.endpoints && sla.endpoints) {
      // An endpoint is routed when some server on the board handles it (an empty route table handles everything).
      const servers = [...sim.topology.nodes.values()].filter((node): node is AppServerNode => node instanceof AppServerNode);
      const routed = sla.endpoints.filter((endpoint) => servers.some((server) => server.routes.length === 0 || server.routes.some((route) => route.endpoint === endpoint)));
      setRow(this.endpoints, String(routed.length), routed.length === sla.endpoints.length);
    }

    // The bar is as wide as the budget earned so far and drains as failures spend it.
    const allowed = (1 - sla.availability) * sim.telemetry.terminal;
    const left = Math.max(0, now.errorBudgetLeft);
    this.budgetBar.style.width = `${allowed > 0 ? Math.min(100, (left / allowed) * 100) : 100}%`;
    this.budgetBar.classList.toggle('spent', now.errorBudgetLeft < 0);
    this.budgetText.textContent = now.errorBudgetLeft < 0 ? `error budget overspent by ${Math.ceil(-now.errorBudgetLeft)}` : `${Math.floor(left)} failures left`;
  }

  /** Shows the final verdict, or clears it with undefined. */
  showVerdict(verdict: Verdict | undefined): void {
    this.verdict.className = `sla-verdict${verdict ? (verdict.pass ? ' pass' : ' fail') : ''}`;
    if (!verdict) this.verdict.textContent = '';
    else if (verdict.pass) this.verdict.textContent = `PASS  ${'★'.repeat(verdict.stars)}${'☆'.repeat(3 - verdict.stars)}`;
    else this.verdict.textContent = `${verdict.meltdownTick === undefined ? 'FAIL' : 'MELTDOWN'}  ${verdict.failed.join(' · ')}`;
  }
}
