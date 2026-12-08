import type { EventBus } from '../../../app/EventBus';
import { AppServerNode, type Route } from '../../../engine/nodes/AppServerNode';
import { splitEndpoint } from '../../../engine/core/Status';
import { nodeName } from '../../../canvas/NodeGlyphs';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import { type Panel, label } from './Panel';
import { allEndpoints, allMixes, select } from './Traffic';

const WITH_BODY = new Set(['POST', 'PUT', 'PATCH']);
const PAGES = ['all', '20', '50', '100'];
type Picker = HTMLSelectElement & { set(v: string): void };

/**
 * The server's route table: every endpoint the level's traffic or contract names, whether this
 * server handles it, and for a handler how it treats a partial body and how many rows it returns.
 * Live: a change mid-run is a reconfigure action, not a restart.
 */
export class RoutesPanel implements Panel {
  readonly element = el('div', { class: 'knob' });
  private rows = new Map<string, { toggle: HTMLButtonElement; semantics?: Picker; page?: Picker; store?: Picker }>();
  private readonly accepts = new Map<'json' | 'form', HTMLButtonElement>();
  private built = '';
  private view: NodeView | undefined;

  constructor(private readonly bus: EventBus) {}

  render(view: NodeView): boolean {
    const { node, level, phase } = view;
    if (!(node instanceof AppServerNode) || node.redirect) return false;
    const endpoints = [...new Set([...allEndpoints(level), ...node.routes.map((route) => route.endpoint)])];
    if (endpoints.length === 0) return false;
    this.view = view;
    const partial = allMixes(level).some((entry) => entry.partial);
    const bodies = endpoints.some((endpoint) => WITH_BODY.has(splitEndpoint(endpoint)[0]));
    // A server wired to more than one store lets each route choose its store (World 3).
    const stores = node.stores.length > 1 ? node.stores.map((id) => ({ value: id, label: `→ ${view.sim.topology.positions.get(id)?.label ?? nodeName(view.sim.topology.nodes.get(id)?.type ?? id)}` })) : [];
    const key = `${level.id}|${endpoints.join(',')}|${node.routes.map((r) => r.rows ?? '').join(',')}|${stores.map((s) => s.value).join(',')}`;
    if (key !== this.built) this.build(key, endpoints, node.routes, partial, bodies, stores);
    const live = phase !== 'done';
    for (const [endpoint, row] of this.rows) {
      const route = node.routes.find((r) => r.endpoint === endpoint);
      row.toggle.classList.toggle('active', node.table.handles(endpoint));
      row.toggle.disabled = !live;
      const requires = route?.requires;
      label(row.toggle, requires ? `${endpoint}  ·  ${requires}` : endpoint);
      if (row.semantics) {
        row.semantics.hidden = !route;
        row.semantics.disabled = !live;
        if (route) row.semantics.set(route.semantics ?? (splitEndpoint(endpoint)[0] === 'PUT' ? 'replace' : 'merge'));
      }
      if (row.page) {
        row.page.hidden = !route;
        row.page.disabled = !live;
        if (route) row.page.set(route.pageSize === undefined ? 'all' : String(route.pageSize));
      }
      if (row.store) {
        row.store.hidden = !route;
        row.store.disabled = !live;
        if (route) row.store.set(route.store !== undefined && node.stores.includes(route.store) ? route.store : (node.stores[0] ?? ''));
      }
    }
    for (const [type, button] of this.accepts) {
      button.classList.toggle('active', !node.accepts || node.accepts.includes(type));
      button.disabled = !live;
    }
    return true;
  }

  private build(key: string, endpoints: string[], routes: Route[], partial: boolean, bodies: boolean, stores: { value: string; label: string }[]): void {
    this.built = key;
    this.rows = new Map();
    this.accepts.clear();
    const children: (HTMLElement | false)[] = [el('div', { class: 'knob-title' }, 'Routes')];
    for (const endpoint of endpoints) {
      const toggle = el('button', { class: 'btn route', type: 'button' }, endpoint);
      toggle.addEventListener('click', () => this.toggle(endpoint));
      const [method] = splitEndpoint(endpoint);
      const row: NonNullable<ReturnType<typeof this.rows.get>> = { toggle };
      children.push(toggle);
      if (partial && (method === 'PUT' || method === 'PATCH')) {
        row.semantics = select(
          [{ value: 'replace', label: 'replace: missing fields become null' }, { value: 'merge', label: 'merge: only sent fields change' }, { value: 'reject-partial', label: 'reject partial bodies: 400' }],
          (value) => this.patchRoute(endpoint, { semantics: value as NonNullable<Route['semantics']> }),
        );
        children.push(row.semantics);
      }
      if (routes.find((r) => r.endpoint === endpoint)?.rows !== undefined) {
        row.page = select(PAGES.map((p) => ({ value: p, label: p === 'all' ? 'page size: all rows' : `page size: ${p} rows` })), (value) => this.patchRoute(endpoint, value === 'all' ? { pageSize: undefined } : { pageSize: Number(value) }));
        children.push(row.page);
      }
      if (stores.length > 0) {
        row.store = select(stores, (value) => this.patchRoute(endpoint, { store: value }));
        children.push(row.store);
      }
      this.rows.set(endpoint, row);
    }
    if (bodies) {
      children.push(el('div', { class: 'knob-title' }, 'Accepts'));
      for (const type of ['json', 'form'] as const) {
        const button = el('button', { class: 'btn route', type: 'button' }, type === 'json' ? 'application/json' : 'x-www-form-urlencoded');
        button.addEventListener('click', () => this.toggleAccept(type));
        this.accepts.set(type, button);
        children.push(button);
      }
    }
    this.element.replaceChildren(...children.filter((child): child is HTMLElement => child !== false));
  }

  private current(): Route[] | undefined {
    const node = this.view?.node;
    return node instanceof AppServerNode ? node.routes : undefined;
  }

  private emit(routes: Route[]): void {
    if (this.view) this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { routes } });
  }

  /** A table with nothing in it would mean "everything", so the last route cannot be switched off. */
  private toggle(endpoint: string): void {
    const routes = this.current();
    const level = this.view?.level;
    if (!routes || !level) return;
    const handled = routes.length === 0 ? allEndpoints(level).map((e) => ({ endpoint: e })) : routes;
    const next = handled.some((r) => r.endpoint === endpoint) ? handled.filter((r) => r.endpoint !== endpoint) : [...handled, { endpoint }];
    if (next.length > 0) this.emit(next);
  }

  private patchRoute(endpoint: string, patch: { [K in keyof Route]?: Route[K] | undefined }): void {
    const routes = this.current();
    if (routes) this.emit(routes.map((route) => (route.endpoint === endpoint ? (Object.fromEntries(Object.entries({ ...route, ...patch }).filter(([, v]) => v !== undefined)) as unknown as Route) : route)));
  }

  private toggleAccept(type: 'json' | 'form'): void {
    const node = this.view?.node;
    if (!this.view || !(node instanceof AppServerNode)) return;
    const current = node.accepts ?? ['json', 'form'];
    const next = current.includes(type) ? current.filter((t) => t !== type) : [...current, type];
    if (next.length > 0) this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { accepts: next } });
  }
}
