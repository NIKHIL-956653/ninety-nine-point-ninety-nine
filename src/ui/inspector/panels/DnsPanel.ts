import type { EventBus } from '../../../app/EventBus';
import { DnsAuthoritativeNode, DnsResolverNode } from '../../../engine/nodes/DnsNodes';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import { type Panel, label } from './Panel';
import { allHosts, select } from './Traffic';

/** TTL slider stops, seconds: a log scale from one second to five minutes. */
const TTLS = [1, 2, 5, 10, 20, 30, 60, 120, 300];

/** The DNS knobs: the resolver's cache switch and hit rate; the zone's records (one per host the traffic asks for) and the record TTL. */
export class DnsPanel implements Panel {
  readonly element = el('div', { class: 'knob' });
  private readonly cache = el('button', { class: 'btn action', type: 'button' });
  private readonly hits = el('p', { class: 'inspector-note' });
  private readonly ttl = el('input', { type: 'range', min: '0', max: String(TTLS.length - 1), step: '1', class: 'knob-slider' });
  private readonly ttlText = el('span', { class: 'knob-value' });
  private records = new Map<string, HTMLSelectElement & { set(v: string): void }>();
  private built = '';
  private view: NodeView | undefined;

  constructor(private readonly bus: EventBus) {
    this.cache.addEventListener('click', () => {
      const node = this.view?.node;
      if (this.view && node instanceof DnsResolverNode) this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { cache: !node.cache } });
    });
    this.ttl.addEventListener('input', () => (this.ttlText.textContent = `${TTLS[Number(this.ttl.value)] ?? 1} s`));
    this.ttl.addEventListener('change', () => this.view && this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { ttlS: TTLS[Number(this.ttl.value)] ?? 1 } }));
  }

  render(view: NodeView): boolean {
    const { node, phase } = view;
    this.view = view;
    if (node instanceof DnsResolverNode) return this.resolver(node, phase === 'done');
    if (node instanceof DnsAuthoritativeNode) return this.zone(view, node, phase === 'done');
    return false;
  }

  private resolver(node: DnsResolverNode, done: boolean): boolean {
    if (this.built !== 'resolver') {
      this.built = 'resolver';
      this.element.replaceChildren(el('div', { class: 'knob-title' }, 'Resolver'), this.cache, this.hits);
    }
    label(this.cache, `Cache answers  ·  ${node.cache ? 'on' : 'off'}`);
    this.cache.classList.toggle('active', node.cache);
    this.cache.disabled = done;
    const total = node.hits + node.misses;
    this.hits.textContent = total > 0 ? `${Math.round(node.hits)} hits  ·  ${Math.round(node.misses)} walked the chain  ·  ${Math.round((100 * node.hits) / total)}%` : '—';
    return true;
  }

  private zone(view: NodeView, node: DnsAuthoritativeNode, done: boolean): boolean {
    const hosts = allHosts(view.level);
    const servers = [...view.sim.topology.nodes.values()].filter((candidate) => candidate.type === 'app-server').map((candidate) => candidate.id);
    const key = `zone|${hosts.join(',')}|${servers.join(',')}`;
    if (this.built !== key) {
      this.built = key;
      this.records = new Map();
      const options = [{ value: '', label: 'no record' }, ...servers.map((id) => ({ value: id, label: view.sim.topology.positions.get(id)?.label ?? id }))];
      const rows = hosts.flatMap((host) => {
        const picker = select(options, (value) => this.record(host, value));
        this.records.set(host, picker);
        return [el('div', { class: 'field' }, el('span', { class: 'field-label' }, host)), picker];
      });
      this.element.replaceChildren(el('div', { class: 'knob-title' }, 'Records'), ...rows, el('div', { class: 'field' }, el('span', { class: 'field-label' }, 'Record TTL'), this.ttlText), this.ttl);
    }
    for (const [host, picker] of this.records) {
      picker.set(node.target(host) ?? '');
      picker.disabled = done;
    }
    const stop = TTLS.findIndex((ttl) => ttl >= node.ttlS);
    if (document.activeElement !== this.ttl) {
      this.ttl.value = String(stop < 0 ? TTLS.length - 1 : stop);
      this.ttlText.textContent = `${node.ttlS} s`;
    }
    this.ttl.disabled = done;
    return true;
  }

  /** One record per host. A wildcard in the broken zone is replaced by explicit records as the player fills them in. */
  private record(host: string, to: string): void {
    const node = this.view?.node;
    if (!this.view || !(node instanceof DnsAuthoritativeNode)) return;
    const zone: Record<string, string> = {};
    for (const h of allHosts(this.view.level)) {
      const current = h === host ? to : (node.target(h) ?? '');
      if (current) zone[h] = current;
    }
    this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { zone } });
  }
}
