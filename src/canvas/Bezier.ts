import type { Vec2 } from './Camera';

/** Wire geometry (blueprint 3.3): cubic Beziers with horizontal control points, and an arc-length table so particles move at an even pace. */

/** Segments in the arc-length table. */
const STEPS = 24;
/** Control points sit this share of the horizontal distance out from each end. */
const CONTROL_SHARE = 0.4;
/** ...but never closer than this, so a wire that runs backwards still leaves and enters horizontally. */
const MIN_CONTROL = 40;

export interface Curve {
  /** Start, two control points, end. */
  readonly points: readonly [number, number, number, number, number, number, number, number];
  readonly length: number;
  /** Cumulative length at each of STEPS + 1 evenly spaced parameter values. */
  readonly lengths: Float32Array;
}

/** The curve of a wire from an output port to an input port. */
export function wireCurve(from: Vec2, to: Vec2): Curve {
  const reach = Math.max(MIN_CONTROL, Math.abs(to.x - from.x) * CONTROL_SHARE);
  const points = [from.x, from.y, from.x + reach, from.y, to.x - reach, to.y, to.x, to.y] as const;
  const lengths = new Float32Array(STEPS + 1);
  const at = { x: from.x, y: from.y };
  let [px, py, total] = [from.x, from.y, 0];
  for (let i = 1; i <= STEPS; i++) {
    evaluate(points, i / STEPS, at);
    total += Math.hypot(at.x - px, at.y - py);
    lengths[i] = total;
    [px, py] = [at.x, at.y];
  }
  return { points, length: total, lengths };
}

function evaluate(p: Curve['points'], t: number, out: Vec2): Vec2 {
  const u = 1 - t;
  const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  out.x = a * p[0] + b * p[2] + c * p[4] + d * p[6];
  out.y = a * p[1] + b * p[3] + c * p[5] + d * p[7];
  return out;
}

/** The point a `share` (0..1) of the way along the wire by distance. Writes into `out`: no allocation per particle. */
export function pointAlong(curve: Curve, share: number, out: Vec2): Vec2 {
  const target = Math.min(1, Math.max(0, share)) * curve.length;
  let i = 1;
  while (i < STEPS && (curve.lengths[i] ?? 0) < target) i++;
  const [before, after] = [curve.lengths[i - 1] ?? 0, curve.lengths[i] ?? 0];
  const within = after > before ? (target - before) / (after - before) : 0;
  return evaluate(curve.points, (i - 1 + within) / STEPS, out);
}

/** Shortest distance from a point to the wire, for hit-testing. */
export function distanceTo(curve: Curve, x: number, y: number): number {
  const at = { x: 0, y: 0 };
  let best = Infinity;
  for (let i = 0; i <= 2 * STEPS; i++) {
    evaluate(curve.points, i / (2 * STEPS), at);
    best = Math.min(best, Math.hypot(at.x - x, at.y - y));
  }
  return best;
}

/** Traces the wire into the current path. */
export function tracePath(ctx: CanvasRenderingContext2D, curve: Curve): void {
  const p = curve.points;
  ctx.moveTo(p[0], p[1]);
  ctx.bezierCurveTo(p[2], p[3], p[4], p[5], p[6], p[7]);
}
