/**
 * The three stacked canvases (blueprint 3.10): `static` (grid and wires, redrawn only when the
 * view or topology changes), `particles` and `nodes` (both redrawn every frame).
 * Owns sizing: each backing store tracks the container and the device pixel ratio.
 */

export const LAYER_NAMES = ['static', 'particles', 'nodes'] as const;
export type LayerName = (typeof LAYER_NAMES)[number];

/** Above 2x the extra pixels cost fill rate on integrated GPUs for no visible gain. */
export const MAX_DPR = 2;

export type ResizeListener = (width: number, height: number, dpr: number) => void;

export class Layers {
  readonly canvas: Record<LayerName, HTMLCanvasElement>;
  readonly ctx: Record<LayerName, CanvasRenderingContext2D>;
  /** Size in CSS pixels. */
  width = 0;
  height = 0;
  dpr = 1;

  private readonly listeners = new Set<ResizeListener>();
  private readonly observer: ResizeObserver;
  private dprQuery: MediaQueryList | undefined;
  private readonly onDprChange = (): void => this.measure();

  /** `root` must contain one `<canvas data-layer="...">` per layer. */
  constructor(private readonly root: HTMLElement) {
    const canvas = {} as Record<LayerName, HTMLCanvasElement>;
    const ctx = {} as Record<LayerName, CanvasRenderingContext2D>;
    for (const name of LAYER_NAMES) {
      const element = root.querySelector<HTMLCanvasElement>(`canvas[data-layer="${name}"]`);
      // The static layer paints the background, so it can be opaque; the two above it must stay transparent.
      const context = element?.getContext('2d', { alpha: name !== 'static' });
      if (!element || !context) throw new Error(`Layers: missing 2D canvas for layer "${name}"`);
      canvas[name] = element;
      ctx[name] = context;
    }
    this.canvas = canvas;
    this.ctx = ctx;
    this.observer = new ResizeObserver(() => this.measure());
    this.observer.observe(root);
    this.measure();
  }

  /** Subscribes to size and DPR changes, and is called once right away with the current size. */
  onResize(listener: ResizeListener): () => void {
    this.listeners.add(listener);
    listener(this.width, this.height, this.dpr);
    return () => this.listeners.delete(listener);
  }

  /** Clears a whole layer, whatever transform is set on it. */
  clear(name: LayerName): void {
    const ctx = this.ctx[name];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas[name].width, this.canvas[name].height);
  }

  dispose(): void {
    this.observer.disconnect();
    this.dprQuery?.removeEventListener('change', this.onDprChange);
    this.listeners.clear();
  }

  private measure(): void {
    const width = Math.max(1, Math.round(this.root.clientWidth));
    const height = Math.max(1, Math.round(this.root.clientHeight));
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    this.watchDpr();
    if (width === this.width && height === this.height && dpr === this.dpr) return;

    this.width = width;
    this.height = height;
    this.dpr = dpr;
    for (const name of LAYER_NAMES) {
      // Assigning width or height wipes the canvas, so every listener must repaint.
      this.canvas[name].width = Math.round(width * dpr);
      this.canvas[name].height = Math.round(height * dpr);
    }
    for (const listener of this.listeners) listener(width, height, dpr);
  }

  /** A resolution media query fires once, when the ratio stops matching: re-arm it on every measure. */
  private watchDpr(): void {
    this.dprQuery?.removeEventListener('change', this.onDprChange);
    this.dprQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    this.dprQuery.addEventListener('change', this.onDprChange);
  }
}
