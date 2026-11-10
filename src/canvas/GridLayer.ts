import type { Camera } from './Camera';

/** Board background and the 24 px grid (blueprint 3.1). Drawn on the static layer, only when the view changes. */

export const GRID_STEP = 24;
/** Lines closer than this on screen merge into a coarser grid instead of turning to noise. */
const MIN_SPACING_PX = 12;
const GRID_ALPHA = 0.6;

export interface GridColors {
  bg: string;
  grid: string;
}

/** Grid spacing in world units at this zoom: 24, doubling while the lines would crowd. */
export function gridStep(zoom: number): number {
  let step = GRID_STEP;
  while (step * zoom < MIN_SPACING_PX) step *= 2;
  return step;
}

export class GridLayer {
  constructor(private readonly colors: GridColors) {}

  draw(ctx: CanvasRenderingContext2D, camera: Camera, dpr: number): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = this.colors.bg;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    // Only the part of the board that is on screen.
    const view = camera.visibleBounds();
    const { board } = camera;
    const step = gridStep(camera.zoom);
    const x0 = Math.max(board.minX, Math.ceil(view.minX / step) * step);
    const y0 = Math.max(board.minY, Math.ceil(view.minY / step) * step);
    const x1 = Math.min(board.maxX, view.maxX);
    const y1 = Math.min(board.maxY, view.maxY);
    const topLeft = camera.worldToScreen(Math.max(board.minX, view.minX), Math.max(board.minY, view.minY));
    const bottomRight = camera.worldToScreen(x1, y1);
    const [left, top] = [Math.round(topLeft.x * dpr), Math.round(topLeft.y * dpr)];
    const [width, height] = [Math.round(bottomRight.x * dpr) - left, Math.round(bottomRight.y * dpr) - top];
    if (width <= 0 || height <= 0) return;

    // Device-pixel rectangles stay crisp at any zoom. One path, one fill: crossings are not painted twice.
    const line = Math.max(1, Math.round(dpr));
    ctx.beginPath();
    for (let x = x0; x <= x1; x += step) ctx.rect(Math.round(camera.worldToScreen(x, 0).x * dpr), top, line, height);
    for (let y = y0; y <= y1; y += step) ctx.rect(left, Math.round(camera.worldToScreen(0, y).y * dpr), width, line);
    ctx.globalAlpha = GRID_ALPHA;
    ctx.fillStyle = this.colors.grid;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}
