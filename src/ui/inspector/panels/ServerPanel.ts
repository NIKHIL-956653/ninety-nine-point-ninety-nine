import type { EventBus } from '../../../app/EventBus';
import { AppServerNode } from '../../../engine/nodes/AppServerNode';
import { SinkNode } from '../../../engine/nodes/ExternalNodes';
import { nodeName } from '../../../canvas/NodeGlyphs';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import { type Panel, label } from './Panel';
import { select } from './Traffic';

/** An App Server's answers: a legacy address's redirect (301 or 302, and where to), and what its 500s say. */
export class ServerPanel implements Panel {
  readonly element: HTMLElement;
  private readonly redirectTitle = el('div', { class: 'knob-title' }, 'Redirect');
  private readonly kind = el('button', { class: 'btn action', type: 'button' });
  private readonly bodyTitle = el('div', { class: 'knob-title' }, 'Error body');
  private readonly body = el('button', { class: 'btn action', type: 'button' });
  private readonly note = el('p', { class: 'inspector-note' });
  private target = select([], () => undefined);
  private targets = '';
  private view: NodeView | undefined;

  constructor(private readonly bus: EventBus) {
    this.element = el('div', { class: 'knob' }, this.redirectTitle, this.kind, this.target, this.bodyTitle, this.body, this.note);
    this.kind.addEventListener('click', () => {
      const node = this.view?.node;
      if (this.view && node instanceof AppServerNode && node.redirect) this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { redirect: { ...node.redirect, permanent: !node.redirect.permanent } } });
    });
    this.body.addEventListener('click', () => {
      const node = this.view?.node;
      if (this.view && node instanceof AppServerNode) this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { errorBody: node.errorBody === 'detailed' ? 'generic' : 'detailed' } });
    });
  }

  render(view: NodeView): boolean {
    const { node, sim, phase } = view;
    if (!(node instanceof AppServerNode)) return false;
    this.view = view;
    const done = phase === 'done';
    const redirect = node.redirect;
    const scanner = [...sim.topology.nodes.values()].some((candidate) => candidate instanceof SinkNode && candidate.kind === 'scanner');
    this.redirectTitle.hidden = this.kind.hidden = this.target.hidden = !redirect;
    if (redirect) {
      label(this.kind, redirect.permanent ? '301 Moved Permanently  ·  clients remember' : '302 Found  ·  clients bounce every time');
      this.kind.classList.toggle('active', redirect.permanent);
      this.kind.disabled = done;
      // Anything a traffic source is wired to can be the new address.
      const candidates = [...new Set([...sim.topology.clients.keys()].flatMap((id) => [...sim.topology.outgoing(id)]))].filter((id) => id !== view.id);
      if (candidates.join(',') !== this.targets) {
        this.targets = candidates.join(',');
        const fresh = select(candidates.map((id) => ({ value: id, label: `→ ${sim.topology.positions.get(id)?.label ?? nodeName(sim.topology.nodes.get(id)?.type ?? id)}` })), (value) => this.retarget(value));
        this.target.replaceWith(fresh);
        this.target = fresh;
      }
      this.target.set(redirect.to);
      this.target.disabled = done;
    }
    this.bodyTitle.hidden = this.body.hidden = this.note.hidden = !scanner || !!redirect;
    if (scanner && !redirect) {
      label(this.body, node.errorBody === 'detailed' ? 'detailed: names the database host' : 'generic: details go to the log');
      this.body.classList.toggle('active', node.errorBody === 'generic');
      this.body.disabled = done;
      this.note.textContent = node.errorBody === 'detailed' ? '500 { "error": "db-server-01 refused connection" }' : '500 { "error": "internal error", "id": "7f3a" }';
    }
    return redirect !== undefined || scanner;
  }

  private retarget(to: string): void {
    const node = this.view?.node;
    if (this.view && node instanceof AppServerNode && node.redirect) this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { redirect: { ...node.redirect, to } } });
  }
}
