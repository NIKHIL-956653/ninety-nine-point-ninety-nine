import { GRID_STEP } from '../canvas/GridLayer';
import { CARD_H, CARD_W } from '../canvas/NodeGlyphs';
import { CATALOG } from '../levels/catalog/NodeCatalog';
import type { BoardSpec, LevelSpec, NodeSpec, NodeType } from '../levels/schema/LevelSpec';

/** The board the player is building: every build-phase edit, with undo. It only edits the spec; the session rebuilds the preview from it. */

const clone = <T>(value: T): T => structuredClone(value);
const snap = (value: number): number => Math.round(value / GRID_STEP) * GRID_STEP;
type Ranged = Extract<NodeSpec, { type: 'static-router' }>;

export class BoardEditor {
  board: BoardSpec;
  private readonly undoStack: BoardSpec[] = [];

  /** `changed` runs after every edit that needs the preview rebuilt. */
  constructor(private readonly level: LevelSpec, private readonly changed: () => void) {
    this.board = clone(level.board);
  }

  undo(): void {
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.board = previous;
    this.changed();
  }

  connect(from: string, to: string): void {
    this.edit((board) => board.links.push({ from, to }));
  }

  removeWire(from: string, to: string): void {
    this.edit((board) => (board.links = board.links.filter((link) => link.from !== from || link.to !== to)));
  }

  removeNode(id: string): void {
    this.edit((board) => {
      board.nodes = board.nodes.filter((node) => node.id !== id);
      board.links = board.links.filter((link) => link.from !== id && link.to !== id);
    });
  }

  /** Moves a card without a rebuild or an undo step: a drag is hundreds of these. Returns false if it was already there. */
  move(id: string, x: number, y: number): boolean {
    const spec = this.board.nodes.find((node) => node.id === id);
    if (!spec || (spec.x === x && spec.y === y)) return false;
    [spec.x, spec.y] = [x, y];
    return true;
  }

  /** A fresh node of `type` at a world point, nudged down until it overlaps nothing. Returns its id. */
  place(type: NodeType, x: number, y: number): string | undefined {
    const entry = CATALOG[type];
    if (!entry || !this.level.toolbox.nodes.includes(type)) return undefined;
    let n = 1;
    while (this.board.nodes.some((node) => node.id === `${type}-${n}`)) n++;
    const px = snap(x);
    let py = snap(y);
    while (this.board.nodes.some((node) => Math.abs(node.x - px) < CARD_W + 12 && Math.abs(node.y - py) < CARD_H + 30)) py += GRID_STEP * 5;
    const spec = entry.make(`${type}-${n}`, [px, py]);
    this.inherit(spec);
    this.edit((board) => board.nodes.push(spec));
    return spec.id;
  }

  configure(nodeId: string, patch: Record<string, unknown>): void {
    this.edit((board) => {
      const spec = board.nodes.find((node) => node.id === nodeId);
      if (spec) spec.config = { ...spec.config, ...patch } as never;
    });
  }

  setWire(from: string, to: string, tls: boolean): void {
    this.edit((board) => {
      const link = board.links.find((l) => l.from === from && l.to === to);
      if (link) link.tls = tls;
    });
  }

  private edit(change: (board: BoardSpec) => void): void {
    this.undoStack.push(clone(this.board));
    change(this.board);
    for (const node of this.board.nodes) if (node.type === 'static-router') this.syncRanges(node);
    this.changed();
  }

  /**
   * A node from the Toolbox is the same build the level started with: a new server carries the
   * routes the old ones have, and a new store holds the level's dataset.
   */
  private inherit(spec: NodeSpec): void {
    for (const first of this.level.board.nodes) {
      if (spec.type === 'app-server' && first.type === 'app-server' && first.config.routes) spec.config.routes ??= clone(first.config.routes);
      if (spec.type === 'sql-db' && first.type === 'sql-db' && first.config.dataset) spec.config.dataset ??= first.config.dataset;
    }
  }

  /** Keeps a Static Router's ranges in step with its wires: one range per wired server, in wire order, covering every key. */
  private syncRanges(router: Ranged): void {
    const targets = this.board.links.filter((link) => link.from === router.id).map((link) => link.to);
    const keys = this.keySpace(router);
    const kept = router.config.ranges.filter((range) => targets.includes(range.to));
    for (const to of targets) {
      if (kept.some((range) => range.to === to)) continue;
      // A newly wired server takes the top half of what the last one had.
      const last = kept[kept.length - 1];
      if (last) last.upTo = Math.floor(((kept[kept.length - 2]?.upTo ?? 0) + keys) / 2);
      kept.push({ upTo: keys, to });
    }
    // Each boundary stays above the one before it and leaves a key for every range after it; the last range runs to the end.
    kept.forEach((range, i) => {
      const floor = (kept[i - 1]?.upTo ?? 0) + 1;
      range.upTo = i === kept.length - 1 ? keys : Math.min(keys - (kept.length - 1 - i), Math.max(floor, range.upTo));
    });
    router.config.ranges = kept;
  }

  private keySpace(router: Ranged): number {
    for (const node of this.board.nodes) {
      const keys = node.type === 'client' ? node.config?.keys : undefined;
      if (keys) return 'weights' in keys ? keys.weights.length : keys.count;
    }
    return Math.max(26, ...router.config.ranges.map((range) => range.upTo));
  }
}
