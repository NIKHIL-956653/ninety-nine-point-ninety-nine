/** The board's colours as canvas-ready strings. The source of truth is ui/styles/tokens.css (blueprint 3.1). */

export const DEFAULT_PALETTE = {
  bg: '#070a12',
  grid: '#1e293b',
  panel: '#0d1322',
  ink: '#e6edf7',
  inkDim: '#8b97ad',
  read: '#22d3ee',
  write: '#f59e0b',
  hit: '#34d399',
  error: '#f43f5e',
  clientErr: '#fb923c',
  redirect: '#fde047',
  bot: '#a855f7',
  dns: '#f8fafc',
  stale: '#94a3b8',
};
export type Palette = typeof DEFAULT_PALETTE;
export type ColourName = keyof Palette;

const TOKENS: Partial<Record<ColourName, string>> = { inkDim: '--ink-dim', clientErr: '--client-err' };

/** Reads the palette from the page's CSS tokens. A token that is missing or not a plain hex colour keeps its default. */
export function readPalette(root: Element = document.documentElement): Palette {
  const styles = getComputedStyle(root);
  const palette = { ...DEFAULT_PALETTE };
  for (const name of Object.keys(palette) as ColourName[]) {
    const value = styles.getPropertyValue(TOKENS[name] ?? `--${name}`).trim();
    if (/^#[0-9a-f]{6}$/i.test(value)) palette[name] = value;
  }
  return palette;
}

/** `hex` at `alpha`, as an rgba() string. */
export function withAlpha(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** A straight blend of two hex colours: t = 0 gives `a`, t = 1 gives `b`. Returns hex, so blends can be blended again. */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [Number.parseInt(a.slice(1), 16), Number.parseInt(b.slice(1), 16)];
  const channel = (shift: number): number => Math.round(((x >> shift) & 255) * (1 - t) + ((y >> shift) & 255) * t) << shift;
  return `#${(channel(16) | channel(8) | channel(0)).toString(16).padStart(6, '0')}`;
}
