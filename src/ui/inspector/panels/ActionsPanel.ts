import type { EventBus } from '../../../app/EventBus';
import { AppServerNode, OPTIMIZE_FACTOR, PARALLEL_CHUNKS } from '../../../engine/nodes/AppServerNode';
import { INDEX_FACTOR, SqlDbNode } from '../../../engine/nodes/SqlDbNode';
import { el } from '../../dom';
import type { NodeView } from '../Inspector';
import { type Panel, label, trim } from './Panel';

/** One-click changes to how a node does its work: Optimize Code and Parallelize on a server, Add Index on a database. Numbers only. */
export class ActionsPanel implements Panel {
  readonly element: HTMLElement;
  private readonly optimize = el('button', { class: 'btn action', type: 'button' });
  private readonly optimizeNote = el('p', { class: 'inspector-note' });
  private readonly parallel = el('button', { class: 'btn action', type: 'button' });
  private readonly parallelNote = el('p', { class: 'inspector-note' });
  private readonly index = el('button', { class: 'btn action', type: 'button' });
  private readonly indexNote = el('p', { class: 'inspector-note' });
  private view: NodeView | undefined;

  constructor(bus: EventBus) {
    this.element = el('div', { class: 'knob' }, this.optimize, this.optimizeNote, this.parallel, this.parallelNote, this.index, this.indexNote);
    const act = (type: 'optimizeCode' | 'addIndex'): void => {
      if (this.view) bus.emit('command', { type: 'action', action: { type, nodeId: this.view.id } });
    };
    this.optimize.addEventListener('click', () => act('optimizeCode'));
    this.index.addEventListener('click', () => act('addIndex'));
    this.parallel.addEventListener('click', () => {
      const node = this.view?.node;
      if (this.view && node instanceof AppServerNode) bus.emit('command', { type: 'configure', nodeId: this.view.id, patch: { parallelize: !node.parallelize } });
    });
  }

  render(view: NodeView): boolean {
    const { node, level, phase } = view;
    this.view = view;
    const allowed = (action: string): boolean => level.toolbox.actions.includes(action as never);
    const server = node instanceof AppServerNode ? node : undefined;
    const store = node instanceof SqlDbNode ? node : undefined;
    const heavy = [...level.wave.mix, ...level.chaos.flatMap((entry) => (entry.type === 'mixShift' ? entry.mix : []))].find((entry) => entry.cpuMs !== undefined);

    const canOptimize = server !== undefined && allowed('optimizeCode');
    this.optimize.hidden = this.optimizeNote.hidden = !canOptimize;
    if (server && canOptimize) {
      const [ms, left] = [server.capacity.serviceMs, server.optimizationsLeft];
      label(this.optimize, `Optimize Code  (${left} left)`);
      this.optimize.disabled = left <= 0 || phase === 'done';
      this.optimizeNote.textContent = left > 0 ? `${Math.round(ms)} ms → ${Math.round(ms * OPTIMIZE_FACTOR)} ms  ·  ${trim(server.maxRPS)} → ${trim(server.maxRPS / OPTIMIZE_FACTOR)} RPS` : `${Math.round(ms)} ms  ·  ${trim(server.maxRPS)} RPS`;
    }

    const canParallel = server !== undefined && heavy?.cpuMs !== undefined;
    this.parallel.hidden = this.parallelNote.hidden = !canParallel;
    if (server && canParallel && heavy?.cpuMs !== undefined) {
      label(this.parallel, server.parallelize ? `Parallelize  ·  on (${PARALLEL_CHUNKS} chunks)` : 'Parallelize  ·  off');
      this.parallel.classList.toggle('active', server.parallelize);
      this.parallel.disabled = phase === 'done';
      this.parallelNote.textContent = `${heavy.cpuMs} ms job → ${server.parallelize ? heavy.cpuMs / PARALLEL_CHUNKS : heavy.cpuMs} ms  ·  ${heavy.cpuMs} ms of CPU either way`;
    }

    const canIndex = store !== undefined && allowed('addIndex');
    this.index.hidden = this.indexNote.hidden = !canIndex;
    if (store && canIndex) {
      label(this.index, store.indexed ? 'Index  ·  added' : 'Add Index');
      this.index.disabled = store.indexed || phase === 'done';
      this.indexNote.textContent = store.indexed ? `${trim(store.readRps)} reads/s` : `${trim(store.readRps)} → ${trim(store.readRps / INDEX_FACTOR)} reads/s`;
    }
    return canOptimize || canParallel || canIndex;
  }
}
