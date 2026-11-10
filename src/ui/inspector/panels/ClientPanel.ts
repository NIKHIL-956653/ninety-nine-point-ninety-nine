import type { EventBus } from '../../../app/EventBus';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import { type Panel, label } from './Panel';
import { allMixes } from './Traffic';

/** The Traffic Source's front door: its DNS caches when a resolver is wired, where logins put their credentials, and which verb a partial update uses. */
export class ClientPanel implements Panel {
  readonly element: HTMLElement;
  private readonly browser = el('button', { class: 'btn action', type: 'button' });
  private readonly os = el('button', { class: 'btn action', type: 'button' });
  private readonly credentials = el('button', { class: 'btn action', type: 'button' });
  private readonly verb = el('button', { class: 'btn action', type: 'button' });
  private readonly cacheTitle = el('div', { class: 'knob-title' }, 'DNS caches');
  private view: NodeView | undefined;

  constructor(private readonly bus: EventBus) {
    this.element = el('div', { class: 'knob' }, this.cacheTitle, this.browser, this.os, this.credentials, this.verb);
    this.browser.addEventListener('click', () => this.flip('browserCache'));
    this.os.addEventListener('click', () => this.flip('osCache'));
    this.credentials.addEventListener('click', () => this.set({ credentialsIn: this.door()?.credentialsIn === 'url' ? 'body' : 'url' }));
    this.verb.addEventListener('click', () => this.flip('patchForPartial'));
  }

  render(view: NodeView): boolean {
    const { client, sim, level, phase } = view;
    if (!client || client.attacker) return false;
    this.view = view;
    const door = client.frontDoor;
    const dns = sim.topology.outgoing(client.id).some((id) => sim.topology.nodes.get(id)?.type === 'dns-resolver');
    const mixes = allMixes(level);
    const logins = mixes.some((entry) => entry.credentials);
    const partial = mixes.some((entry) => entry.partial);
    this.cacheTitle.hidden = this.browser.hidden = this.os.hidden = !dns;
    this.credentials.hidden = !logins;
    this.verb.hidden = !partial;
    label(this.browser, `Browser cache  ·  ${door.browserCache ? 'on (TTL, 60 s cap)' : 'off'}`);
    label(this.os, `OS cache  ·  ${door.osCache ? 'on (full TTL)' : 'off'}`);
    label(this.credentials, `Credentials in  ·  ${door.credentialsIn === 'url' ? 'URL  (?user=…&password=…)' : 'body'}`);
    label(this.verb, `Partial updates  ·  ${door.patchForPartial ? 'PATCH' : 'PUT'}`);
    this.browser.classList.toggle('active', door.browserCache);
    this.os.classList.toggle('active', door.osCache);
    this.credentials.classList.toggle('active', door.credentialsIn === 'body');
    this.verb.classList.toggle('active', door.patchForPartial);
    for (const button of [this.browser, this.os, this.credentials, this.verb]) button.disabled = phase === 'done';
    return dns || logins || partial;
  }

  private door() {
    return this.view?.client?.frontDoor;
  }

  private flip(knob: 'browserCache' | 'osCache' | 'patchForPartial'): void {
    const door = this.door();
    if (door) this.set({ [knob]: !door[knob] });
  }

  /** The board spec keeps these under `frontDoor`; the live node takes them flat. The session knows which it is applying. */
  private set(patch: Record<string, unknown>): void {
    const door = this.door();
    if (!this.view || !door) return;
    const frontDoor = { browserCache: door.browserCache, osCache: door.osCache, credentialsIn: door.credentialsIn, patchForPartial: door.patchForPartial, ...patch };
    this.bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { frontDoor } });
  }
}
