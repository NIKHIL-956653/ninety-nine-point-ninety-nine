import type { EventBus, Phase } from '../../app/EventBus';
import type { Link } from '../../engine/core/Topology';
import type { Simulation } from '../../engine/index';
import type { ClientNode } from '../../engine/nodes/ClientNode';
import type { NodeBase } from '../../engine/nodes/NodeBase';
import type { LevelSpec } from '../../levels/schema/LevelSpec';
import { el } from '../dom';
import { WirePanel } from './WirePanel';

/** The Inspector drawer (blueprint 3.5): opens for the selected node and hosts one panel per tab. */

/** What a tab is shown: the selected node as it is right now. */
export interface NodeView {
  id: string;
  /** The name on its card. */
  name: string;
  /** Undefined for a traffic source, which has no queue or capacity; the source is `client` instead. */
  node: NodeBase | undefined;
  client: ClientNode | undefined;
  sim: Simulation;
  level: LevelSpec;
  phase: Phase;
}

/** A selected wire, for the wire panel. */
export interface WireView {
  link: Link;
  level: LevelSpec;
  phase: Phase;
}

/** How the Inspector looks things up in the current run. Each returns undefined once the thing is gone. */
export interface Lookup {
  node(id: string): NodeView | undefined;
  wire(from: string, to: string): WireView | undefined;
}

export interface Tab {
  readonly title: string;
  readonly element: HTMLElement;
  /** Fills or refreshes the panel for this node. Called on selection and then several times a second. */
  render(view: NodeView): void;
}

/** Tabs repaint at most this often. */
const REFRESH_MS = 150;

export class Inspector {
  private readonly root: HTMLElement;
  private readonly title = el('h2', { class: 'inspector-title' });
  private readonly tabBar = el('div', { class: 'inspector-tabs', role: 'tablist' });
  private readonly body = el('div', { class: 'inspector-body' });
  private selected: string | undefined;
  private wire: { from: string; to: string } | undefined;
  private readonly wirePanel: WirePanel;
  private active = 0;
  private lastPaint = 0;

  constructor(mountId: string, bus: EventBus, private readonly tabs: readonly Tab[], private readonly lookup: Lookup) {
    const root = document.getElementById(mountId);
    if (!root) throw new Error(`index.html is missing #${mountId}`);
    this.root = root;
    this.wirePanel = new WirePanel(bus);
    tabs.forEach((tab, index) => {
      const button = el('button', { class: 'inspector-tab', type: 'button', role: 'tab' }, tab.title);
      button.addEventListener('click', () => this.show(index));
      this.tabBar.append(button);
    });
    bus.on('select', (id) => this.select(id));
    bus.on('wire', (wire) => this.selectWire(wire));
    bus.on('phase', () => this.paint());
  }

  /** Call every frame with the real time; the open tab repaints at its own slower rate. */
  update(realMs: number): void {
    if ((this.selected === undefined && !this.wire) || realMs - this.lastPaint < REFRESH_MS) return;
    this.lastPaint = realMs;
    this.paint();
  }

  dispose(): void {
    this.root.replaceChildren();
  }

  private select(id: string | undefined): void {
    this.selected = id;
    if (id === undefined || !this.lookup.node(id)) {
      if (!this.wire) this.root.replaceChildren(); // an empty mount hides itself
    } else {
      this.wire = undefined;
      this.root.replaceChildren(this.title, this.tabBar, this.body);
      this.show(this.active);
    }
  }

  private selectWire(wire: { from: string; to: string } | undefined): void {
    this.wire = wire;
    if (wire && this.lookup.wire(wire.from, wire.to)) {
      this.title.textContent = 'Wire';
      this.root.replaceChildren(this.title, this.wirePanel.element);
      this.paint();
    } else if (this.selected === undefined) this.root.replaceChildren();
  }

  private show(index: number): void {
    this.active = index;
    [...this.tabBar.children].forEach((button, i) => button.classList.toggle('active', i === index));
    const tab = this.tabs[index];
    if (tab) this.body.replaceChildren(tab.element);
    this.paint();
  }

  private paint(): void {
    const wire = this.wire && this.lookup.wire(this.wire.from, this.wire.to);
    if (wire) return this.wirePanel.render(wire);
    const view = this.selected === undefined ? undefined : this.lookup.node(this.selected);
    if (!view) return;
    this.title.textContent = view.name;
    this.tabs[this.active]?.render(view);
  }
}

/** A label and a value on one line: the unit every tab is built from. */
export class Field {
  readonly element: HTMLElement;
  private readonly value = el('span', { class: 'field-value' });

  constructor(label: string) {
    this.element = el('div', { class: 'field' }, el('span', { class: 'field-label' }, label), this.value);
  }

  set(text: string, tone: '' | 'warn' | 'bad' = ''): void {
    if (this.value.textContent !== text) this.value.textContent = text;
    this.value.className = `field-value ${tone}`.trim();
  }
}
