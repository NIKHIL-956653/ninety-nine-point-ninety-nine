import type { EventBus } from '../../app/EventBus';
import { el } from '../dom';
import type { NodeView, Tab } from './Inspector';
import { ActionsPanel } from './panels/ActionsPanel';
import { ClientPanel } from './panels/ClientPanel';
import { DnsPanel } from './panels/DnsPanel';
import { GatePanel } from './panels/GatePanel';
import { LbPanel } from './panels/LbPanel';
import type { Panel } from './panels/Panel';
import { RangePanel } from './panels/RangePanel';
import { RoutesPanel } from './panels/RoutesPanel';
import { ServerPanel } from './panels/ServerPanel';
import { SqlSchemaPanel } from './panels/SqlSchemaPanel';
import { StorePanel } from './panels/StorePanel';
import { TierPanel } from './panels/TierPanel';

/**
 * Config (blueprint 3.5): the knobs and actions this level allows on this node, one panel per kind.
 * Every change goes out as a command; what it buys shows up live in the General tab and on the board.
 */
export class ConfigTab implements Tab {
  readonly title = 'Config';
  readonly element: HTMLElement;
  private readonly panels: Panel[];
  private readonly empty = el('p', { class: 'inspector-note' }, '—');

  constructor(bus: EventBus) {
    this.panels = [new TierPanel(bus), new ActionsPanel(bus), new ServerPanel(bus), new RoutesPanel(bus), new LbPanel(bus), new RangePanel(bus), new DnsPanel(bus), new GatePanel(bus), new ClientPanel(bus), new SqlSchemaPanel(bus), new StorePanel(bus)];
    this.element = el('div', { class: 'tab' }, ...this.panels.map((panel) => panel.element), this.empty);
  }

  render(view: NodeView): void {
    let shown = 0;
    for (const panel of this.panels) {
      const visible = panel.render(view);
      panel.element.hidden = !visible;
      if (visible) shown++;
    }
    this.empty.hidden = shown > 0;
  }
}
