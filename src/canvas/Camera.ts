/** Pan, zoom and world/screen mapping for the board. World units are CSS pixels at zoom 1. */

export interface Vec2 {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2.5;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** Screen pixels along each edge that something else is drawn over. */
export type Inset = Record<'left' | 'right' | 'top' | 'bottom', number>;
const NO_INSET: Inset = { left: 0, right: 0, top: 0, bottom: 0 };

export class Camera {
  /** World point at the centre of the viewport. */
  x: number;
  y: number;
  zoom = 1;
  /** Viewport size in CSS pixels. */
  viewW = 0;
  viewH = 0;
  /** Bumped on every change, so the static layer redraws only when the view moved. */
  version = 0;

  constructor(readonly board: Bounds) {
    this.x = (board.minX + board.maxX) / 2;
    this.y = (board.minY + board.maxY) / 2;
  }

  resize(viewW: number, viewH: number): void {
    this.viewW = viewW;
    this.viewH = viewH;
    this.version++;
  }

  worldToScreen(wx: number, wy: number): Vec2 {
    return { x: (wx - this.x) * this.zoom + this.viewW / 2, y: (wy - this.y) * this.zoom + this.viewH / 2 };
  }

  screenToWorld(sx: number, sy: number): Vec2 {
    return { x: (sx - this.viewW / 2) / this.zoom + this.x, y: (sy - this.viewH / 2) / this.zoom + this.y };
  }

  /** Drags the board by a screen-space delta: the world follows the pointer. */
  panBy(dxScreen: number, dyScreen: number): void {
    this.moveTo(this.x - dxScreen / this.zoom, this.y - dyScreen / this.zoom);
  }

  /** Zooms by `factor`, keeping the world point under the screen point (the cursor) where it is. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const anchor = this.screenToWorld(sx, sy);
    this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const moved = this.screenToWorld(sx, sy);
    this.moveTo(this.x + anchor.x - moved.x, this.y + anchor.y - moved.y);
  }

  /** Centres `area` (default: the whole board) and picks the largest zoom that shows all of it, with a margin in CSS pixels. */
  /** Frames `area` in the view, keeping `margin` px clear and staying out of the screen `inset` the HUD covers. */
  fit(margin = 48, area: Bounds = this.board, inset: Inset = NO_INSET): void {
    const { minX, minY, maxX, maxY } = area;
    const [freeW, freeH] = [this.viewW - inset.left - inset.right - 2 * margin, this.viewH - inset.top - inset.bottom - 2 * margin];
    const scale = Math.min(freeW / (maxX - minX), freeH / (maxY - minY));
    this.zoom = clamp(scale > 0 ? scale : MIN_ZOOM, MIN_ZOOM, MAX_ZOOM);
    // The free area's centre is off the view's centre by half the difference between the insets.
    this.moveTo((minX + maxX) / 2 - (inset.left - inset.right) / (2 * this.zoom), (minY + maxY) / 2 - (inset.top - inset.bottom) / (2 * this.zoom));
  }

  /** The world rectangle currently on screen. */
  visibleBounds(): Bounds {
    const halfW = this.viewW / 2 / this.zoom;
    const halfH = this.viewH / 2 / this.zoom;
    return { minX: this.x - halfW, minY: this.y - halfH, maxX: this.x + halfW, maxY: this.y + halfH };
  }

  /** Sets a context to draw in world coordinates on a canvas backed at `dpr` device pixels per CSS pixel. */
  apply(ctx: CanvasRenderingContext2D, dpr: number): void {
    const scale = this.zoom * dpr;
    ctx.setTransform(scale, 0, 0, scale, (this.viewW / 2) * dpr - this.x * scale, (this.viewH / 2) * dpr - this.y * scale);
  }

  /** The view centre never leaves the board, so the board can never be lost off screen. */
  private moveTo(x: number, y: number): void {
    this.x = clamp(x, this.board.minX, this.board.maxX);
    this.y = clamp(y, this.board.minY, this.board.maxY);
    this.version++;
  }
}
