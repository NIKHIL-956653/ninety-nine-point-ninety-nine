import type { MixEntry, WaveSpec } from '../../levels/schema/WaveSpec';
import type { Rng } from '../core/Rng';

/** The arithmetic of a wave: its rate at a moment, and drawing from its mix and keys. */

/** λ(t) of a wave in requests per second: linear between keyframes, flat before the first and after the last. */
export function waveRps(wave: WaveSpec, seconds: number): number {
  const frames = wave.keyframes;
  let previous = frames[0];
  if (!previous || seconds <= previous.t) return previous?.rps ?? 0;
  for (const frame of frames) {
    if (seconds < frame.t) return previous.rps + ((frame.rps - previous.rps) * (seconds - previous.t)) / (frame.t - previous.t);
    previous = frame;
  }
  return previous.rps;
}

/** Cumulative distribution over keys 1..K from a weight per key. */
export function cumulative(weights: ArrayLike<number>): Float64Array {
  const cdf = new Float64Array(weights.length);
  let total = 0;
  for (let i = 0; i < weights.length; i++) cdf[i] = total += weights[i] ?? 0;
  for (let i = 0; i < cdf.length; i++) cdf[i] = (cdf[i] ?? 0) / total;
  return cdf;
}

/** One entry of a mix, by share. A single-entry mix draws nothing from the Rng. */
export function pick(mix: readonly MixEntry[], rng: Rng): MixEntry {
  let last = mix[0];
  if (mix.length === 1 && last) return last;
  let u = rng.next();
  for (const entry of mix) {
    last = entry;
    if ((u -= entry.share) < 0) break;
  }
  if (!last) throw new RangeError('empty request mix');
  return last;
}
