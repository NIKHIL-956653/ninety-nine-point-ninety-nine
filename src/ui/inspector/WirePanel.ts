import type { EventBus } from '../../app/EventBus';
import { el } from '../dom';
import { Field, type WireView } from './Inspector';

/** The Inspector for a selected wire: its latency and, where the level's contract asks for it, the TLS toggle. */
export class WirePanel {
  readonly element: HTMLElement;
  private readonly latency = new Field('Latency, each way');
  private readonly transport = new Field('Transport');
  private readonly toggle = el('button', { class: 'btn action', type: 'button' });
  private link: WireView['link'] | undefined;

  constructor(bus: EventBus) {
    this.element = el('div', { class: 'tab' }, this.latency.element, this.transport.element, this.toggle);
    this.toggle.addEventListener('click', () => {
      if (this.link) bus.emit('command', { type: 'wire', from: this.link.from, to: this.link.to, tls: !this.link.tls });
    });
  }

  render({ link, level, phase }: WireView): void {
    this.link = link;
    this.latency.set(`${link.latencyMs} ms`);
    this.transport.set(link.tls ? 'TLS' : 'plain HTTP', link.tls ? '' : 'warn');
    // The toggle belongs to levels whose contract counts plain wires, or what leaks over them.
    const { integrity = {} } = level.sla;
    this.toggle.hidden = !('plaintextWires' in integrity || 'leakedCredentials' in integrity);
    this.toggle.disabled = phase !== 'build';
    const label = link.tls ? 'Turn TLS off' : 'Turn TLS on';
    if (this.toggle.textContent !== label) this.toggle.textContent = label;
  }
}
