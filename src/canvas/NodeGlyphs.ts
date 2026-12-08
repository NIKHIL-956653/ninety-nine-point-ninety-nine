/** One vector glyph per node type, and the card geometry every canvas layer shares (blueprint 3.4). */

/** A node card, in world units, centred on the node's position. */
export const CARD_W = 96;
export const CARD_H = 64;
export const CARD_RADIUS = 10;
/** Ports sit mid-height on the card's left (input) and right (output) edges. */
export const PORT_RADIUS = 5;
export const inPort = (x: number, y: number): { x: number; y: number } => ({ x: x - CARD_W / 2, y });
export const outPort = (x: number, y: number): { x: number; y: number } => ({ x: x + CARD_W / 2, y });

/** Names shown under a card that has no label of its own. */
const NAMES: Record<string, string> = {
  client: 'Traffic Source',
  'app-server': 'App Server',
  'sql-db': 'SQL Database',
  'document-db': 'Document DB',
  'key-value': 'Key-Value Store',
  columnar: 'Columnar Store',
  'graph-db': 'Graph DB',
  'load-balancer': 'Load Balancer',
  'static-router': 'Static Router',
  'gpu-worker': 'GPU Worker',
  'auth-gate': 'Auth Gate',
};
export const nodeName = (type: string): string => NAMES[type] ?? type;

type Painter = (ctx: CanvasRenderingContext2D, s: number) => void;

/** Each painter draws inside a box from -s to +s, with the stroke already set. */
const GLYPHS: Record<string, Painter> = {
  // People arriving: two heads and shoulders.
  client(ctx, s) {
    for (const [dx, scale] of [[-0.35, 0.9], [0.4, 0.7]] as const) {
      ctx.moveTo(dx * s + 0.28 * s * scale, -0.35 * s * scale);
      ctx.arc(dx * s, -0.35 * s * scale, 0.28 * s * scale, 0, Math.PI * 2);
      ctx.moveTo(dx * s - 0.5 * s * scale, 0.7 * s);
      ctx.quadraticCurveTo(dx * s, -0.1 * s * scale, dx * s + 0.5 * s * scale, 0.7 * s);
    }
  },
  // A rack: three stacked units with status lights.
  'app-server'(ctx, s) {
    for (const row of [-0.62, -0.1, 0.42]) {
      ctx.roundRect(-0.8 * s, row * s, 1.6 * s, 0.4 * s, 0.08 * s);
      ctx.moveTo(-0.52 * s, (row + 0.2) * s);
      ctx.lineTo(-0.5 * s, (row + 0.2) * s);
    }
  },
  // A cylinder: the classic database.
  'sql-db'(ctx, s) {
    ctx.ellipse(0, -0.55 * s, 0.7 * s, 0.25 * s, 0, 0, Math.PI * 2);
    ctx.moveTo(-0.7 * s, -0.55 * s);
    ctx.lineTo(-0.7 * s, 0.55 * s);
    ctx.ellipse(0, 0.55 * s, 0.7 * s, 0.25 * s, 0, Math.PI, 0, true);
    ctx.lineTo(0.7 * s, -0.55 * s);
    ctx.moveTo(-0.7 * s, 0);
    ctx.ellipse(0, 0, 0.7 * s, 0.25 * s, 0, Math.PI, 0, true);
  },
  // A stack of documents with a folded corner: self-contained, any shape.
  'document-db'(ctx, s) {
    for (const [dx, dy] of [[0.18, -0.18], [0, 0], [-0.18, 0.18]] as const) {
      ctx.moveTo((-0.5 + dx) * s, (-0.6 + dy) * s);
      ctx.lineTo((0.2 + dx) * s, (-0.6 + dy) * s);
      ctx.lineTo((0.5 + dx) * s, (-0.3 + dy) * s);
      ctx.lineTo((0.5 + dx) * s, (0.6 + dy) * s);
      ctx.lineTo((-0.5 + dx) * s, (0.6 + dy) * s);
      ctx.closePath();
    }
    ctx.moveTo(-0.42 * s, 0.25 * s);
    ctx.lineTo(0.1 * s, 0.25 * s);
    ctx.moveTo(-0.42 * s, 0.42 * s);
    ctx.lineTo(0.2 * s, 0.42 * s);
  },
  // A key: ring and shaft.
  'key-value'(ctx, s) {
    ctx.moveTo(-0.15 * s, -0.25 * s);
    ctx.arc(-0.35 * s, -0.25 * s, 0.2 * s, 0, Math.PI * 2);
    ctx.moveTo(-0.15 * s, -0.25 * s);
    ctx.lineTo(0.55 * s, 0.45 * s);
    ctx.moveTo(0.35 * s, 0.25 * s);
    ctx.lineTo(0.5 * s, 0.1 * s);
    ctx.moveTo(0.2 * s, 0.4 * s);
    ctx.lineTo(0.35 * s, 0.25 * s);
  },
  // Three columns, one lit by the query.
  columnar(ctx, s) {
    for (const x of [-0.45, -0.1, 0.25]) ctx.rect(x * s, -0.55 * s, 0.2 * s, 1.1 * s);
    ctx.moveTo(-0.1 * s, -0.2 * s);
    ctx.lineTo(0.1 * s, -0.2 * s);
    ctx.moveTo(-0.1 * s, 0.05 * s);
    ctx.lineTo(0.1 * s, 0.05 * s);
    ctx.moveTo(-0.1 * s, 0.3 * s);
    ctx.lineTo(0.1 * s, 0.3 * s);
  },
  // Nodes and edges.
  'graph-db'(ctx, s) {
    const pts: [number, number][] = [[-0.45, -0.35], [0.35, -0.45], [0.45, 0.35], [-0.3, 0.45], [0.02, 0.02]];
    for (const [a, b] of [[0, 4], [1, 4], [2, 4], [3, 4], [0, 1], [2, 3]] as const) {
      const [p, q] = [pts[a], pts[b]];
      if (p && q) {
        ctx.moveTo(p[0] * s, p[1] * s);
        ctx.lineTo(q[0] * s, q[1] * s);
      }
    }
    for (const [x, y] of pts) {
      ctx.moveTo((x + 0.09) * s, y * s);
      ctx.arc(x * s, y * s, 0.09 * s, 0, Math.PI * 2);
    }
  },
  // One line in, three out: it chooses.
  'load-balancer'(ctx, s) {
    ctx.moveTo(-0.85 * s, 0);
    ctx.lineTo(-0.2 * s, 0);
    for (const dy of [-0.65, 0, 0.65]) {
      ctx.moveTo(-0.2 * s, 0);
      ctx.lineTo(0.75 * s, dy * s);
      ctx.moveTo(0.5 * s, (dy - 0.18) * s);
      ctx.lineTo(0.75 * s, dy * s);
      ctx.lineTo(0.5 * s, (dy + 0.18) * s);
    }
  },
  // A signpost: two fixed arrows on a post.
  'static-router'(ctx, s) {
    ctx.moveTo(0, -0.85 * s);
    ctx.lineTo(0, 0.85 * s);
    ctx.rect(0, -0.7 * s, 0.6 * s, 0.4 * s);
    ctx.lineTo(0.85 * s, -0.5 * s);
    ctx.lineTo(0.6 * s, -0.3 * s);
    ctx.rect(-0.6 * s, -0.1 * s, 0.6 * s, 0.4 * s);
    ctx.moveTo(-0.6 * s, -0.1 * s);
    ctx.lineTo(-0.85 * s, 0.1 * s);
    ctx.lineTo(-0.6 * s, 0.3 * s);
  },
  // A chip: a die with pins on every side.
  'gpu-worker'(ctx, s) {
    ctx.roundRect(-0.55 * s, -0.55 * s, 1.1 * s, 1.1 * s, 0.1 * s);
    ctx.rect(-0.22 * s, -0.22 * s, 0.44 * s, 0.44 * s);
    for (const at of [-0.3, 0, 0.3]) {
      for (const [x1, y1, x2, y2] of [[at, -0.55, at, -0.85], [at, 0.55, at, 0.85], [-0.55, at, -0.85, at], [0.55, at, 0.85, at]] as const) {
        ctx.moveTo(x1 * s, y1 * s);
        ctx.lineTo(x2 * s, y2 * s);
      }
    }
  },
  // A padlock.
  'auth-gate'(ctx, s) {
    ctx.roundRect(-0.6 * s, -0.1 * s, 1.2 * s, 0.9 * s, 0.12 * s);
    ctx.moveTo(-0.35 * s, -0.1 * s);
    ctx.lineTo(-0.35 * s, -0.4 * s);
    ctx.arc(0, -0.4 * s, 0.35 * s, Math.PI, 0);
    ctx.lineTo(0.35 * s, -0.1 * s);
    ctx.moveTo(0, 0.25 * s);
    ctx.lineTo(0, 0.5 * s);
  },
};

/** A node type with no glyph of its own yet gets a plain rounded box. */
const fallback: Painter = (ctx, s) => ctx.roundRect(-0.7 * s, -0.7 * s, 1.4 * s, 1.4 * s, 0.2 * s);

/** Draws the glyph for `type` centred on (x, y), fitting a box of half-size `size`. */
export function drawGlyph(ctx: CanvasRenderingContext2D, type: string, x: number, y: number, size: number, colour: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.strokeStyle = colour;
  ctx.lineWidth = Math.max(1.2, size * 0.12);
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath();
  (GLYPHS[type] ?? fallback)(ctx, size);
  ctx.stroke();
  ctx.restore();
}

/** Registers the glyph and display name for a node type. Each later phase adds its nodes here. */
export function registerGlyph(type: string, name: string, painter: Painter): void {
  GLYPHS[type] = painter;
  NAMES[type] = name;
}
