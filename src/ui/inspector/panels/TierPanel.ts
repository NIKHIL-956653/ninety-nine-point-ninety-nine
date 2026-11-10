import type { EventBus } from '../../../app/EventBus';
import { tiersOf } from '../../../levels/catalog/Tiers';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import type { Panel } from './Panel';

/**
 * The tier ladder: one button per size with what it buys and costs. Before Start Traffic a change
 * is just a different machine; mid-run it is an upgrade, with the restart that comes with it.
 */
export class TierPanel implements Panel {
  readonly element = el('div', { class: 'knob' });
  private readonly buttons = new Map<string, HTMLButtonElement>();
  private built = '';
  private view: NodeView | undefined;

  constructor(private readonly bus: EventBus) {}

  render(view: NodeView): boolean {
    const { node, level, phase } = view;
    const current = node && 'tier' in node && typeof node.tier === 'string' ? node.tier : undefined;
    const ladder = node ? tiersOf(node.type) : [];
    if (!node || current === undefined || ladder.length === 0 || !level.toolbox.actions.includes('setTier')) return false;
    this.view = view;
    if (this.built !== node.type) {
      this.built = node.type;
      this.buttons.clear();
      this.element.replaceChildren(
        el('div', { class: 'knob-title' }, 'Tier'),
        ...ladder.map((option) => {
          const button = el('button', { class: 'btn tier', type: 'button' }, el('b', {}, option.tier), el('span', {}, option.capacity), el('span', {}, `$${option.monthlyCost}`));
          button.addEventListener('click', () => this.pick(option.tier, option.monthlyCost));
          this.buttons.set(option.tier, button);
          return button;
        }),
      );
    }
    for (const [tier, button] of this.buttons) {
      button.classList.toggle('active', tier === current);
      button.disabled = phase === 'done' || !node.alive;
    }
    return true;
  }

  private pick(tier: string, monthlyCost: number): void {
    const view = this.view;
    if (!view?.node || ('tier' in view.node && view.node.tier === tier)) return;
    if (view.phase === 'build') this.bus.emit('command', { type: 'configure', nodeId: view.id, patch: { tier, monthlyCost } });
    else this.bus.emit('command', { type: 'action', action: { type: 'setTier', nodeId: view.id, tier, monthlyCost } });
  }
}
