import type { EventBus } from '../../../app/EventBus';
import { AuthGateNode } from '../../../engine/nodes/GateNodes';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import type { Panel } from './Panel';
import { allEndpoints, select } from './Traffic';

/** The Auth Gate's rules: for every endpoint the traffic names, who may pass. Public: anyone. Login: 401 without one. Admin: 403 for anyone else. */
export class GatePanel implements Panel {
  readonly element = el('div', { class: 'knob' });
  private rules = new Map<string, HTMLSelectElement & { set(v: string): void }>();
  private built = '';
  private view: NodeView | undefined;

  constructor(private readonly bus: EventBus) {}

  render(view: NodeView): boolean {
    const { node, level, phase } = view;
    if (!(node instanceof AuthGateNode)) return false;
    this.view = view;
    const endpoints = allEndpoints(level);
    if (endpoints.length === 0) return false;
    const key = `${level.id}|${endpoints.join(',')}`;
    if (key !== this.built) {
      this.built = key;
      this.rules = new Map();
      const options = [{ value: 'public', label: 'public: anyone' }, { value: 'login', label: 'login required: 401 without' }, { value: 'admin', label: 'admin only: 403 for others' }];
      const rows = endpoints.flatMap((endpoint) => {
        const picker = select(options, (value) => this.rule(endpoint, value));
        this.rules.set(endpoint, picker);
        return [el('div', { class: 'field' }, el('span', { class: 'field-label' }, endpoint)), picker];
      });
      this.element.replaceChildren(el('div', { class: 'knob-title' }, 'Who may pass'), ...rows);
    }
    // An empty protect list means everything needs a login; the picker shows that as it is.
    for (const [endpoint, picker] of this.rules) {
      picker.set(node.adminOnly.includes(endpoint) ? 'admin' : node.protect.length === 0 || node.protect.includes(endpoint) ? 'login' : 'public');
      picker.disabled = phase === 'done';
    }
    return true;
  }

  private rule(endpoint: string, value: string): void {
    const node = this.view?.node;
    if (!this.view || !(node instanceof AuthGateNode)) return;
    const endpoints = allEndpoints(this.view.level);
    const current = (e: string): string => (e === endpoint ? value : node.adminOnly.includes(e) ? 'admin' : node.protect.length === 0 || node.protect.includes(e) ? 'login' : 'public');
    const protect = endpoints.filter((e) => current(e) !== 'public');
    const adminOnly = endpoints.filter((e) => current(e) === 'admin');
    // Nothing protected at all is written as an explicit "protect nothing": a sentinel no endpoint is called.
    this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { protect: protect.length > 0 ? protect : ['-'], adminOnly } });
  }
}
