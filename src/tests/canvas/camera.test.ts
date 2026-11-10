import { describe, expect, it } from 'vitest';
import { type Bounds, Camera, MAX_ZOOM, MIN_ZOOM } from '../../canvas/Camera';
import { GRID_STEP, GridLayer, gridStep } from '../../canvas/GridLayer';

const BOARD: Bounds = { minX: 0, minY: 0, maxX: 3840, maxY: 2160 };

function makeCamera(viewW = 1280, viewH = 720): Camera {
  const camera = new Camera(BOARD);
  camera.resize(viewW, viewH);
  return camera;
}

/** Records the calls GridLayer makes, standing in for a 2D context in headless tests. */
function fakeContext(width: number, height: number) {
  const rects: { x: number; y: number; w: number; h: number }[] = [];
  const fills: { style: string; alpha: number }[] = [];
  const transforms: number[][] = [];
  const ctx = {
    canvas: { width, height },
    fillStyle: '',
    globalAlpha: 1,
    setTransform: (...m: number[]) => void transforms.push(m),
    fillRect: () => void fills.push({ style: ctx.fillStyle, alpha: ctx.globalAlpha }),
    beginPath: () => undefined,
    rect: (x: number, y: number, w: number, h: number) => void rects.push({ x, y, w, h }),
    fill: () => void fills.push({ style: ctx.fillStyle, alpha: ctx.globalAlpha }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, rects, fills, transforms };
}

describe('Camera', () => {
  it('starts centred on the board at zoom 1', () => {
    const camera = makeCamera();
    expect(camera.worldToScreen(1920, 1080)).toEqual({ x: 640, y: 360 });
  });

  it('world -> screen -> world is the identity at any pan and zoom', () => {
    const camera = makeCamera();
    camera.zoomAt(200, 500, 1.7);
    camera.panBy(-333, 121);
    const screen = camera.worldToScreen(777.5, 1234.25);
    const world = camera.screenToWorld(screen.x, screen.y);
    expect(world.x).toBeCloseTo(777.5, 9);
    expect(world.y).toBeCloseTo(1234.25, 9);
  });

  it('dragging moves the world with the pointer', () => {
    const camera = makeCamera();
    const before = camera.worldToScreen(1000, 1000);
    camera.panBy(50, -30);
    const after = camera.worldToScreen(1000, 1000);
    expect(after.x - before.x).toBeCloseTo(50, 9);
    expect(after.y - before.y).toBeCloseTo(-30, 9);
  });

  it('zooming keeps the world point under the cursor fixed', () => {
    const camera = makeCamera();
    const anchor = camera.screenToWorld(300, 200);
    camera.zoomAt(300, 200, 1.5);
    expect(camera.zoom).toBeCloseTo(1.5, 12);
    const after = camera.worldToScreen(anchor.x, anchor.y);
    expect(after.x).toBeCloseTo(300, 9);
    expect(after.y).toBeCloseTo(200, 9);
  });

  it('clamps zoom to its limits', () => {
    const camera = makeCamera();
    camera.zoomAt(640, 360, 1000);
    expect(camera.zoom).toBe(MAX_ZOOM);
    camera.zoomAt(640, 360, 1e-6);
    expect(camera.zoom).toBe(MIN_ZOOM);
  });

  it('the view centre cannot leave the board', () => {
    const camera = makeCamera();
    camera.panBy(1e6, 1e6);
    expect([camera.x, camera.y]).toEqual([BOARD.minX, BOARD.minY]);
    camera.panBy(-1e7, -1e7);
    expect([camera.x, camera.y]).toEqual([BOARD.maxX, BOARD.maxY]);
  });

  it('fit shows the whole board with a margin', () => {
    const camera = makeCamera();
    camera.zoomAt(0, 0, 2);
    camera.fit(48);
    const view = camera.visibleBounds();
    expect(view.minX).toBeLessThanOrEqual(BOARD.minX);
    expect(view.maxX).toBeGreaterThanOrEqual(BOARD.maxX);
    expect(view.minY).toBeLessThanOrEqual(BOARD.minY);
    expect(view.maxY).toBeGreaterThanOrEqual(BOARD.maxY);
    expect(camera.worldToScreen(1920, 0).y).toBeCloseTo(48, 6); // the tighter axis (height) touches the margin
    expect(camera.worldToScreen(0, 1080).x).toBeGreaterThan(48);
  });

  it('visibleBounds matches the screen corners', () => {
    const camera = makeCamera();
    camera.zoomAt(100, 100, 0.5);
    const view = camera.visibleBounds();
    expect(camera.screenToWorld(0, 0)).toEqual({ x: view.minX, y: view.minY });
    expect(camera.screenToWorld(1280, 720)).toEqual({ x: view.maxX, y: view.maxY });
  });

  it('bumps its version on every change, and only then', () => {
    const camera = makeCamera();
    const start = camera.version;
    camera.worldToScreen(1, 1);
    camera.visibleBounds();
    expect(camera.version).toBe(start);
    camera.panBy(1, 0);
    camera.zoomAt(0, 0, 1.1);
    camera.resize(800, 600);
    expect(camera.version).toBe(start + 3);
  });

  it('apply() sets a transform that agrees with worldToScreen, in device pixels', () => {
    const camera = makeCamera();
    camera.zoomAt(900, 100, 1.3);
    const { ctx, transforms } = fakeContext(2560, 1440);
    camera.apply(ctx, 2);
    const [a = 0, , , d = 0, e = 0, f = 0] = transforms[0] ?? [];
    const screen = camera.worldToScreen(500, 700);
    expect(a * 500 + e).toBeCloseTo(screen.x * 2, 9);
    expect(d * 700 + f).toBeCloseTo(screen.y * 2, 9);
  });
});

describe('GridLayer', () => {
  it('uses the 24 px grid, doubling the step when zoomed out so lines never crowd', () => {
    expect(gridStep(1)).toBe(GRID_STEP);
    expect(gridStep(0.5)).toBe(24);
    expect(gridStep(0.49)).toBe(48);
    expect(gridStep(MIN_ZOOM)).toBe(48);
    expect(gridStep(MAX_ZOOM)).toBe(24);
  });

  it('paints the background, then exactly the grid lines that are on screen, in one fill', () => {
    const camera = makeCamera(); // sees x 1280..2560, y 720..1440
    const { ctx, rects, fills } = fakeContext(1280, 720);
    new GridLayer({ bg: '#070a12', grid: '#1e293b' }).draw(ctx, camera, 1);

    const vertical = rects.filter((r) => r.w === 1);
    const horizontal = rects.filter((r) => r.h === 1);
    expect(vertical).toHaveLength(53); // x = 1296, 1320, ... 2544
    expect(horizontal).toHaveLength(31); // y = 720, 744, ... 1440
    expect(vertical[0]).toEqual({ x: 16, y: 0, w: 1, h: 720 });
    expect(fills).toEqual([
      { style: '#070a12', alpha: 1 },
      { style: '#1e293b', alpha: 0.6 },
    ]);
  });

  it('draws no grid outside the board, and scales line width with the pixel ratio', () => {
    const camera = makeCamera();
    camera.panBy(1e6, 1e6); // centre on the board's top-left corner
    const { ctx, rects } = fakeContext(2560, 1440);
    new GridLayer({ bg: '#000', grid: '#111' }).draw(ctx, camera, 2);

    const vertical = rects.filter((r) => r.w === 2);
    expect(vertical[0]).toMatchObject({ x: 1280, y: 720 }); // board origin sits mid-screen
    expect(vertical.every((r) => r.x >= 1280 && r.h === 720)).toBe(true);
    expect(vertical).toHaveLength(27); // x = 0, 24, ... 624 world units
  });
});
