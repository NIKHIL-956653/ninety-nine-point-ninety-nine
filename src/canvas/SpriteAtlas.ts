import type { ColourName, Palette } from './Palette';

/**
 * Pre-rendered glow sprites (blueprint 3.2): one per shape and colour at three sizes, drawn once.
 * Particles are then plain drawImage calls with additive blending; nothing uses shadowBlur per frame.
 */

/** Shape carries status, so colour-blind players lose nothing. */
export const SHAPES = ['circle', 'diamond', 'ring', 'triangle', 'square', 'arrow', 'skull', 'hourglass', 'hollow', 'spark', 'key'] as const;
export type Shape = (typeof SHAPES)[number];
export const COLOURS = ['read', 'write', 'hit', 'error', 'clientErr', 'redirect', 'bot', 'dns', 'stale'] as const satisfies readonly ColourName[];
export type SpriteColour = (typeof COLOURS)[number];

/** Radii the sprites are drawn at, in CSS pixels. Other sizes are scaled from the nearest. */
const SIZES = [6, 12, 20] as const;
/** The glow reaches this many radii out, so each cell is 2 * GLOW * radius wide. */
const GLOW = 2.2;

export const spriteId = (shape: Shape, colour: SpriteColour): number => SHAPES.indexOf(shape) * COLOURS.length + COLOURS.indexOf(colour);

export class SpriteAtlas {
  readonly image: HTMLCanvasElement;
  private readonly cell: number;
  /** Device pixels each size's sprite really covers, glow included. Only this much is ever blitted. */
  private readonly extents: number[];

  /** Rebuild (construct a new one) whenever the device pixel ratio changes. */
  constructor(palette: Palette, dpr: number) {
    const largest = SIZES[SIZES.length - 1] ?? 20;
    this.cell = Math.ceil(2 * GLOW * largest * dpr);
    this.extents = SIZES.map((radius) => Math.ceil(2 * GLOW * radius * dpr));
    this.image = document.createElement('canvas');
    this.image.width = this.cell * SIZES.length;
    this.image.height = this.cell * SHAPES.length * COLOURS.length;
    const ctx = this.image.getContext('2d');
    if (!ctx) throw new Error('SpriteAtlas: no 2D context');
    for (const shape of SHAPES) {
      for (const colour of COLOURS) {
        SIZES.forEach((radius, column) => {
          const centre = this.cell / 2;
          ctx.setTransform(dpr, 0, 0, dpr, column * this.cell + centre, spriteId(shape, colour) * this.cell + centre);
          paint(ctx, shape, palette[colour], radius);
        });
      }
    }
  }

  /** Draws sprite `id` centred on (x, y) in device pixels at `radius` CSS pixels. The context's transform must be the identity. */
  draw(ctx: CanvasRenderingContext2D, id: number, x: number, y: number, radius: number, alpha: number): void {
    let column = 0;
    while (column < SIZES.length - 1 && (SIZES[column] ?? 0) < radius) column++;
    const extent = this.extents[column] ?? this.cell;
    const inset = (this.cell - extent) / 2; // small sprites sit in the middle of a cell sized for the largest
    const size = (extent * radius) / (SIZES[column] ?? radius);
    ctx.globalAlpha = alpha;
    ctx.drawImage(this.image, column * this.cell + inset, id * this.cell + inset, extent, extent, x - size / 2, y - size / 2, size, size);
  }
}

function paint(ctx: CanvasRenderingContext2D, shape: Shape, colour: string, r: number): void {
  const glow = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * GLOW);
  glow.addColorStop(0, `${colour}66`);
  glow.addColorStop(1, `${colour}00`);
  ctx.fillStyle = glow;
  ctx.fillRect(-r * GLOW, -r * GLOW, 2 * r * GLOW, 2 * r * GLOW);

  ctx.fillStyle = ctx.strokeStyle = colour;
  ctx.lineWidth = Math.max(1.5, r * 0.28);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  switch (shape) {
    case 'circle':
    case 'spark':
      ctx.arc(0, 0, shape === 'spark' ? r * 0.45 : r, 0, Math.PI * 2);
      break;
    case 'ring':
    case 'hollow':
      ctx.arc(0, 0, r * 0.85, 0, Math.PI * 2);
      ctx.stroke();
      return;
    case 'diamond':
      polygon(ctx, [0, -r * 1.2, r, 0, 0, r * 1.2, -r, 0]);
      break;
    case 'triangle':
      polygon(ctx, [0, -r * 1.1, r, r * 0.8, -r, r * 0.8]);
      break;
    case 'square':
      ctx.rect(-r * 0.85, -r * 0.85, r * 1.7, r * 1.7);
      break;
    case 'arrow':
      polygon(ctx, [-r, -r * 0.4, 0, -r * 0.4, 0, -r, r * 1.1, 0, 0, r, 0, r * 0.4, -r, r * 0.4]);
      break;
    case 'hourglass':
      polygon(ctx, [-r * 0.8, -r, r * 0.8, -r, -r * 0.8, r, r * 0.8, r]);
      break;
    case 'key': // a ring with a toothed stem: a stolen credential
      ctx.arc(-r * 0.4, 0, r * 0.5, 0, Math.PI * 2);
      ctx.rect(0, -r * 0.18, r * 1.1, r * 0.36);
      ctx.rect(r * 0.5, 0, r * 0.22, r * 0.5);
      ctx.rect(r * 0.88, 0, r * 0.22, r * 0.5);
      break;
    case 'skull':
      ctx.arc(0, -r * 0.15, r * 0.9, 0, Math.PI * 2);
      ctx.rect(-r * 0.5, r * 0.45, r, r * 0.55);
      ctx.fill();
      ctx.globalCompositeOperation = 'destination-out'; // punch the eyes out
      ctx.beginPath();
      ctx.arc(-r * 0.36, -r * 0.2, r * 0.24, 0, Math.PI * 2);
      ctx.arc(r * 0.36, -r * 0.2, r * 0.24, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
      return;
  }
  ctx.fill();
}

function polygon(ctx: CanvasRenderingContext2D, xy: number[]): void {
  ctx.moveTo(xy[0] ?? 0, xy[1] ?? 0);
  for (let i = 2; i < xy.length; i += 2) ctx.lineTo(xy[i] ?? 0, xy[i + 1] ?? 0);
  ctx.closePath();
}
