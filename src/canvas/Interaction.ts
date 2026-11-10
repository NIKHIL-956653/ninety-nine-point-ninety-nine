import { distanceTo } from './Bezier';
import type { Camera } from './Camera';
import { GRID_STEP } from './GridLayer';
import { CARD_H, CARD_W, outPort } from './NodeGlyphs';
import type { WireLayer } from './WireLayer';

/** Pointer and keyboard on the board (blueprint 3.8): pan, zoom, select, drag nodes on the grid, drag wires between ports. */

/** Keyboard shortcuts, in the shape the game's command bus takes. */
export type BoardCommand = { type: 'togglePause' } | { type: 'undo' } | { type: 'speed'; speed: 1 | 2 | 4 };

/** What the board lets the pointer do. The session implements these; Interaction never edits anything itself. */
export interface BoardHooks {
  /** Every card on the board: where it is and whether a wire may leave it. */
  cards(): Iterable<{ id: string; x: number; y: number; canWireOut: boolean }>;
  /** Edits are allowed (the build phase). Panning, zooming and selecting always are. */
  editable(): boolean;
  canConnect(from: string, to: string): boolean;
  connect(from: string, to: string): void;
  move(id: string, x: number, y: number): void;
  removeNode(id: string): void;
  removeWire(from: string, to: string): void;
  select(id: string | undefined): void;
  selectWire(wire: { from: string; to: string } | undefined): void;
  command(command: BoardCommand): void;
}

const snap = (value: number): number => Math.round(value / GRID_STEP) * GRID_STEP;
/** How close, in screen pixels, the pointer must be to grab a port or a wire. */
const GRAB_PX = 10;
const KEYS: Record<string, BoardCommand> = { ' ': { type: 'togglePause' }, '1': { type: 'speed', speed: 1 }, '2': { type: 'speed', speed: 2 }, '4': { type: 'speed', speed: 4 } };

export class Interaction {
  /** Selected node id, or selected wire index, for the layers to highlight. */
  selected: string | undefined;
  selectedWire = -1;
  /** The card under the pointer. */
  hover: string | undefined;
  /** A wire being dragged out of `from`: its loose end in world units, and whether dropping here is legal (undefined over empty board). */
  drag: { from: string; x: number; y: number; ok: boolean | undefined } | undefined;

  private moving: { id: string; dx: number; dy: number } | undefined;
  private panning = false;
  private readonly abort = new AbortController();

  constructor(private readonly element: HTMLElement, private readonly camera: Camera, private readonly wires: WireLayer, private readonly hooks: BoardHooks) {
    const on = { signal: this.abort.signal };
    element.addEventListener('pointerdown', this.down, on);
    element.addEventListener('pointermove', this.moved, on);
    element.addEventListener('pointerup', this.up, on);
    element.addEventListener('pointercancel', this.up, on);
    element.addEventListener('wheel', this.wheel, { ...on, passive: false });
    element.addEventListener('contextmenu', (event) => event.preventDefault(), on);
    window.addEventListener('keydown', this.key, on);
  }

  dispose(): void {
    this.abort.abort();
  }

  /** Selects a card (or nothing) and tells the session. */
  select(id: string | undefined, wire = -1): void {
    const picked = this.wires.wires[wire];
    this.selected = id;
    this.selectedWire = picked ? wire : -1;
    this.hooks.select(id);
    this.hooks.selectWire(picked && { from: picked.from, to: picked.to });
  }

  private cardAt(x: number, y: number): string | undefined {
    for (const card of this.hooks.cards()) {
      if (Math.abs(x - card.x) <= CARD_W / 2 + 6 && Math.abs(y - card.y) <= CARD_H / 2) return card.id;
    }
    return undefined;
  }

  /** The card whose output port is within reach of a world point. */
  private outPortAt(x: number, y: number): string | undefined {
    const reach = GRAB_PX / this.camera.zoom;
    for (const card of this.hooks.cards()) {
      const port = outPort(card.x, card.y);
      if (card.canWireOut && Math.hypot(x - port.x, y - port.y) <= reach) return card.id;
    }
    return undefined;
  }

  private wireAt(x: number, y: number): number {
    return this.wires.wires.findIndex((wire) => distanceTo(wire.curve, x, y) <= GRAB_PX / this.camera.zoom);
  }

  private readonly down = (event: PointerEvent): void => {
    if (event.button !== 0 || event.target !== this.element) return; // only the board itself: never a control laid over it
    this.element.setPointerCapture(event.pointerId);
    const { x, y } = this.camera.screenToWorld(event.offsetX, event.offsetY);
    const port = this.hooks.editable() ? this.outPortAt(x, y) : undefined;
    if (port !== undefined) {
      this.drag = { from: port, x, y, ok: undefined };
      return;
    }
    const card = this.cardAt(x, y);
    this.select(card, card === undefined ? this.wireAt(x, y) : -1);
    if (card !== undefined && this.hooks.editable()) {
      const at = [...this.hooks.cards()].find((c) => c.id === card);
      if (at) this.moving = { id: card, dx: at.x - x, dy: at.y - y };
    } else if (card === undefined && this.selectedWire < 0) this.panning = true;
  };

  private readonly moved = (event: PointerEvent): void => {
    const { x, y } = this.camera.screenToWorld(event.offsetX, event.offsetY);
    this.hover = this.cardAt(x, y);
    if (this.drag) {
      const over = this.hover !== undefined && this.hover !== this.drag.from ? this.hover : undefined;
      this.drag = { from: this.drag.from, x, y, ok: over === undefined ? undefined : this.hooks.canConnect(this.drag.from, over) };
    } else if (this.moving) this.hooks.move(this.moving.id, snap(x + this.moving.dx), snap(y + this.moving.dy));
    else if (this.panning) this.camera.panBy(event.movementX, event.movementY);
  };

  private readonly up = (): void => {
    const { drag, hover } = this;
    if (drag?.ok && hover !== undefined) this.hooks.connect(drag.from, hover);
    this.drag = this.moving = undefined;
    this.panning = false;
  };

  private readonly wheel = (event: WheelEvent): void => {
    event.preventDefault();
    this.camera.zoomAt(event.offsetX, event.offsetY, Math.exp(-event.deltaY * 0.0015));
  };

  private readonly key = (event: KeyboardEvent): void => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    const command: BoardCommand | undefined = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' ? { type: 'undo' } : KEYS[event.key];
    if (command) {
      event.preventDefault();
      this.hooks.command(command);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && this.hooks.editable()) {
      const wire = this.wires.wires[this.selectedWire];
      if (this.selected !== undefined) this.hooks.removeNode(this.selected);
      else if (wire) this.hooks.removeWire(wire.from, wire.to);
      this.select(undefined);
    }
  };
}
