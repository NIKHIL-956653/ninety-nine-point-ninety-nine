import type { EventBus } from '../../../app/EventBus';
import { LoadBalancerNode } from '../../../engine/nodes/LoadBalancerNode';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import { type Panel, label } from './Panel';

/** The Load Balancer's knobs: algorithm (one so far), the health-check switch, and the Pool: one light per wired server. */
export class LbPanel implements Panel {
  readonly element: HTMLElement;
  private readonly health = el('button', { class: 'btn action', type: 'button' });
  private readonly note = el('p', { class: 'inspector-note' });
  private readonly pool = el('div', { class: 'pool' });
  private view: NodeView | undefined;
  private built = '';

  constructor(bus: EventBus) {
    this.element = el('div', { class: 'knob' }, el('div', { class: 'knob-title' }, 'Round Robin'), this.health, this.note, el('div', { class: 'knob-title' }, 'Pool'), this.pool);
    this.health.addEventListener('click', () => {
      const node = this.view?.node;
      if (!this.view || !(node instanceof LoadBalancerNode)) return;
      bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { health: { ...node.checker.config, enabled: !node.checker.config.enabled } } });
    });
  }

  render(view: NodeView): boolean {
    const { node, sim, phase } = view;
    if (!(node instanceof LoadBalancerNode)) return false;
    this.view = view;
    const { config } = node.checker;
    label(this.health, config.enabled ? 'Health checks  ·  on' : 'Health checks  ·  off');
    this.health.classList.toggle('active', config.enabled);
    this.health.disabled = phase === 'done';
    this.note.textContent = `every ${config.intervalMs / 1000} s  ·  timeout ${config.timeoutMs} ms  ·  out after ${config.unhealthyThreshold}, back after ${config.healthyThreshold}`;

    const key = node.pool.join('|');
    if (key !== this.built) {
      this.built = key;
      this.pool.replaceChildren(...node.pool.map((id) => el('div', { class: 'pool-row' }, el('i', { class: 'pool-light' }), sim.topology.positions.get(id)?.label ?? id)));
    }
    node.pool.forEach((id, i) => {
      const light = this.pool.children[i]?.firstElementChild;
      if (light) light.className = `pool-light ${config.enabled ? node.checker.state(id) : 'unchecked'}`;
    });
    return true;
  }
}
