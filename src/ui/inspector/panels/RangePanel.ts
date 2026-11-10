import type { EventBus } from '../../../app/EventBus';
import { type KeyRange, StaticRouterNode } from '../../../engine/nodes/LoadBalancerNode';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import type { Panel } from './Panel';

/** The Static Router's range editor: one slider per boundary. Keys read as letters when there are 26 of them. */

const name = (key: number, keys: number): string => (keys === 26 ? String.fromCharCode(64 + key) : String(key));

export class RangePanel implements Panel {
  readonly element = el('div', { class: 'knob' });
  private rows: { slider: HTMLInputElement; text: HTMLElement }[] = [];
  private built = '';
  private view: NodeView | undefined;

  constructor(private readonly bus: EventBus) {}

  render(view: NodeView): boolean {
    const { node, sim, phase } = view;
    if (!(node instanceof StaticRouterNode)) return false;
    this.view = view;
    const { ranges } = node;
    const keys = ranges[ranges.length - 1]?.upTo ?? 0;
    const key = `${view.id}:${ranges.map((range) => range.to).join('|')}:${keys}`;
    if (key !== this.built) {
      this.built = key;
      this.rows = ranges.map((_range, i) => {
        const last = i === ranges.length - 1;
        const slider = el('input', { type: 'range', min: '1', max: String(Math.max(1, keys - 1)), step: '1', class: 'knob-slider', hidden: last });
        // 'change', not 'input': the board is rebuilt on every edit, so it happens once, on release.
        slider.addEventListener('change', () => this.move(i, Number(slider.value)));
        slider.addEventListener('input', () => this.describe(this.preview(i, Number(slider.value)), keys));
        return { slider, text: el('span', { class: 'knob-value' }) };
      });
      this.element.replaceChildren(
        el('div', { class: 'knob-title' }, 'Ranges'),
        ...ranges.flatMap((range, i) => [el('div', { class: 'field' }, el('span', { class: 'field-label' }, sim.topology.positions.get(range.to)?.label ?? range.to), this.rows[i]?.text ?? ''), this.rows[i]?.slider ?? '']),
      );
    }
    this.rows.forEach((row, i) => {
      row.slider.disabled = phase !== 'build';
      if (document.activeElement !== row.slider) row.slider.value = String(ranges[i]?.upTo ?? 1);
    });
    if (!this.rows.some((row) => document.activeElement === row.slider)) this.describe(ranges, keys);
    return true;
  }

  /** The ranges as they would be with boundary `index` moved to `upTo`: neighbours give way, and every range keeps at least one key. */
  private preview(index: number, upTo: number): KeyRange[] {
    const node = this.view?.node;
    const ranges = node instanceof StaticRouterNode ? node.ranges.map((range) => ({ ...range })) : [];
    const keys = ranges[ranges.length - 1]?.upTo ?? 0;
    const moved = ranges[index];
    if (moved) moved.upTo = Math.min(keys - (ranges.length - 1 - index), Math.max(index + 1, upTo));
    for (let i = index + 1; i < ranges.length - 1; i++) ranges[i] = { to: ranges[i]?.to ?? '', upTo: Math.max(ranges[i]?.upTo ?? 0, (ranges[i - 1]?.upTo ?? 0) + 1) };
    for (let i = index - 1; i >= 0; i--) ranges[i] = { to: ranges[i]?.to ?? '', upTo: Math.min(ranges[i]?.upTo ?? 0, (ranges[i + 1]?.upTo ?? 0) - 1) };
    return ranges;
  }

  private move(index: number, upTo: number): void {
    if (this.view) this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { ranges: this.preview(index, upTo) } });
  }

  private describe(ranges: readonly KeyRange[], keys: number): void {
    ranges.forEach((range, i) => {
      const from = (ranges[i - 1]?.upTo ?? 0) + 1;
      const row = this.rows[i];
      if (row) row.text.textContent = from === range.upTo ? name(from, keys) : `${name(from, keys)} – ${name(range.upTo, keys)}`;
    });
  }
}
