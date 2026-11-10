import type { EventBus } from '../../app/EventBus';
import { drawGlyph } from '../../canvas/NodeGlyphs';
import type { Palette } from '../../canvas/Palette';
import { CATALOG } from '../../levels/catalog/NodeCatalog';
import type { LevelSpec, NodeType } from '../../levels/schema/LevelSpec';
import { el } from '../dom';

/**
 * The Toolbox dock (blueprint 3.5): one card per node type this level lets the player add, with
 * its price. Drag a card onto the board to place it there; click to drop it in the middle of the view.
 */

/** Pointer travel below this is a click, not a drag. */
const CLICK_PX = 6;

export class Toolbox {
  readonly element = el('div', { class: 'toolbox' });
  private readonly ghost = el('div', { class: 'toolbox-ghost', hidden: true });
  private readonly cards: HTMLButtonElement[] = [];
  private readonly abort = new AbortController();

  constructor(level: LevelSpec, private readonly bus: EventBus, palette: Palette) {
    for (const type of level.toolbox.nodes) {
      const entry = CATALOG[type];
      if (!entry) continue;
      const icon = el('canvas', { width: 56, height: 40, class: 'toolbox-icon' });
      const ctx = icon.getContext('2d');
      if (ctx) drawGlyph(ctx, type, 28, 20, 13, palette.ink);
      const card = el('button', { class: 'btn toolbox-card', type: 'button', 'data-type': type }, icon, el('span', { class: 'toolbox-name' }, entry.name), el('span', { class: 'toolbox-price' }, entry.price));
      card.addEventListener('pointerdown', (event) => this.grab(event, type, entry.name));
      this.cards.push(card);
    }
    this.element.append(...this.cards);
    document.body.append(this.ghost);
    bus.on('phase', (phase) => this.cards.forEach((card) => (card.disabled = phase !== 'build')));
  }

  dispose(): void {
    this.abort.abort();
    this.ghost.remove();
  }

  /** Follows the pointer with a ghost of the card; on release, places the node where it was dropped. */
  private grab(start: PointerEvent, type: NodeType, name: string): void {
    if (start.button !== 0) return;
    start.preventDefault();
    const origin = { x: start.clientX, y: start.clientY };
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.abort.signal]);
    this.ghost.textContent = name;
    const follow = (event: PointerEvent): void => {
      const moved = Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > CLICK_PX;
      this.ghost.hidden = !moved;
      this.ghost.style.transform = `translate(${event.clientX + 12}px, ${event.clientY + 12}px)`;
    };
    const release = (event: PointerEvent): void => {
      controller.abort();
      const dragged = !this.ghost.hidden;
      this.ghost.hidden = true;
      const overBoard = document.elementFromPoint(event.clientX, event.clientY)?.closest('.board') !== null;
      if (dragged && overBoard) this.bus.emit('command', { type: 'place', nodeType: type, clientX: event.clientX, clientY: event.clientY });
      else if (!dragged) this.bus.emit('command', { type: 'place', nodeType: type });
    };
    window.addEventListener('pointermove', follow, { signal });
    window.addEventListener('pointerup', release, { signal });
    window.addEventListener('pointercancel', () => controller.abort(), { signal });
  }
}
