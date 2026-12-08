import type { EventBus } from '../../../app/EventBus';
import { COLUMNAR_BATCH_COST, COLUMNAR_WRITE_COST, ColumnarNode } from '../../../engine/nodes/NoSqlNodes';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import { type Panel, label } from './Panel';

/** The specialist stores' one knob (World 3): the Columnar Store's Batch Loader, which turns row-at-a-time writes into cheap batches. */
export class StorePanel implements Panel {
  readonly element: HTMLElement;
  private readonly batch = el('button', { class: 'btn action', type: 'button' });
  private readonly note = el('p', { class: 'inspector-note' });
  private view: NodeView | undefined;

  constructor(bus: EventBus) {
    this.element = el('div', { class: 'knob' }, el('div', { class: 'knob-title' }, 'Writes'), this.batch, this.note);
    this.batch.addEventListener('click', () => {
      const node = this.view?.node;
      if (this.view && node instanceof ColumnarNode) bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { batchLoader: !node.batchLoader } });
    });
  }

  render(view: NodeView): boolean {
    const { node, phase } = view;
    if (!(node instanceof ColumnarNode)) return false;
    this.view = view;
    label(this.batch, `Batch Loader  ·  ${node.batchLoader ? 'on' : 'off'}`);
    this.batch.classList.toggle('active', node.batchLoader);
    this.batch.disabled = phase === 'done';
    this.note.textContent = `a write costs ${node.batchLoader ? COLUMNAR_BATCH_COST : COLUMNAR_WRITE_COST} reads`;
    return true;
  }
}
