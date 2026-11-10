import { el, formatMs } from '../dom';
import { Field, type NodeView, type Tab } from './Inspector';

/** General (blueprint 3.5): what the node is, what it costs, and how hard it is working right now. */
export class GeneralTab implements Tab {
  readonly title = 'General';
  readonly element: HTMLElement;
  private readonly kind = new Field('Type');
  private readonly tier = new Field('Tier');
  private readonly cost = new Field('Cost');
  private readonly capacity = new Field('Capacity');
  private readonly service = new Field('Service time');
  private readonly health = new Field('Health');
  private readonly load = new Field('Utilization');
  private readonly queue = new Field('Queue');
  private readonly note = el('p', { class: 'inspector-note' });

  constructor(private readonly nameOf: (type: string) => string) {
    const fields = [this.kind, this.tier, this.cost, this.capacity, this.service, this.health, this.load, this.queue];
    this.element = el('div', { class: 'tab' }, ...fields.map((field) => field.element), this.note);
  }

  render({ node, sim, id }: NodeView): void {
    const client = sim.topology.clients.get(id);
    const serverFields = [this.tier, this.cost, this.capacity, this.service, this.health, this.load, this.queue];
    for (const field of serverFields) field.element.hidden = !node;
    this.note.hidden = !client;
    if (client) {
      this.kind.set(this.nameOf('client'));
      this.note.textContent = `${client.rateAt(sim.tick).toFixed(1)} RPS  ·  timeout ${formatMs(client.timeoutMs)}`;
    }
    if (!node) return;

    const tier = 'tier' in node && typeof node.tier === 'string' ? node.tier : undefined;
    this.kind.set(this.nameOf(node.type));
    this.tier.element.hidden = tier === undefined;
    this.tier.set(tier ?? '');
    this.cost.set(node.monthlyCost > 0 ? `$${node.monthlyCost}/mo` : 'free');
    const degraded = node.effectiveRPS < node.maxRPS * 0.999;
    this.capacity.set(`${trim(node.maxRPS)} RPS${degraded ? `, serving ${trim(node.effectiveRPS)}` : ''}`, degraded ? 'warn' : '');
    this.service.set(`${trim(node.capacity.serviceMs)} ms × ${node.capacity.workers} worker${node.capacity.workers === 1 ? '' : 's'}`);
    this.health.set(node.health, node.health === 'healthy' ? '' : node.health === 'hot' ? 'warn' : 'bad');
    this.load.set(`${Math.round(node.rho * 100)}%`, node.rho > 0.85 ? 'bad' : node.rho >= 0.7 ? 'warn' : '');
    const full = node.queue.depth >= node.queue.maxSize - 1e-6;
    this.queue.set(`${Math.round(node.queue.depth)} of ${trim(node.queue.maxSize)}`, full ? 'bad' : '');
  }
}

/** Up to one decimal, without a trailing ".0". */
const trim = (value: number): string => String(Math.round(value * 10) / 10);
