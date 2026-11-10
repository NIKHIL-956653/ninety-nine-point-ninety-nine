import { registerGlyph } from './NodeGlyphs';

/** Glyphs for World 1's nodes: the DNS set and the sinks outside the system. Registered once, on import. */

// A phonebook: a closed book with a spine and two lines of entries.
registerGlyph('dns-resolver', 'Resolver', (ctx, s) => {
  ctx.roundRect(-0.7 * s, -0.8 * s, 1.4 * s, 1.6 * s, 0.1 * s);
  ctx.moveTo(-0.45 * s, -0.8 * s);
  ctx.lineTo(-0.45 * s, 0.8 * s);
  for (const y of [-0.35, 0, 0.35]) {
    ctx.moveTo(-0.2 * s, y * s);
    ctx.lineTo(0.45 * s, y * s);
  }
});

// The root: a globe with its meridian and equator.
registerGlyph('dns-root', 'Root ×13', (ctx, s) => {
  ctx.arc(0, 0, 0.8 * s, 0, Math.PI * 2);
  ctx.moveTo(-0.8 * s, 0);
  ctx.lineTo(0.8 * s, 0);
  ctx.moveTo(0, -0.8 * s);
  ctx.ellipse(0, 0, 0.35 * s, 0.8 * s, 0, -Math.PI / 2, Math.PI * 1.5);
});

// The TLD: a tag reading ".com" is too small to draw; a tag with a hole.
registerGlyph('dns-tld', '.com TLD', (ctx, s) => {
  ctx.moveTo(-0.8 * s, -0.5 * s);
  ctx.lineTo(0.3 * s, -0.5 * s);
  ctx.lineTo(0.85 * s, 0);
  ctx.lineTo(0.3 * s, 0.5 * s);
  ctx.lineTo(-0.8 * s, 0.5 * s);
  ctx.closePath();
  ctx.moveTo(-0.4 * s, 0);
  ctx.arc(-0.5 * s, 0, 0.12 * s, 0, Math.PI * 2);
});

// The zone: a table of records, three rows.
registerGlyph('dns-auth', 'Zone', (ctx, s) => {
  ctx.rect(-0.8 * s, -0.7 * s, 1.6 * s, 1.4 * s);
  for (const y of [-0.23, 0.23]) {
    ctx.moveTo(-0.8 * s, y * s);
    ctx.lineTo(0.8 * s, y * s);
  }
  ctx.moveTo(-0.15 * s, -0.7 * s);
  ctx.lineTo(-0.15 * s, 0.7 * s);
});

// A sink: a tray things fall into, with an eye above it.
registerGlyph('sink', 'Log', (ctx, s) => {
  ctx.moveTo(-0.8 * s, 0.1 * s);
  ctx.lineTo(-0.6 * s, 0.8 * s);
  ctx.lineTo(0.6 * s, 0.8 * s);
  ctx.lineTo(0.8 * s, 0.1 * s);
  ctx.closePath();
  ctx.moveTo(-0.6 * s, -0.4 * s);
  ctx.quadraticCurveTo(0, -1 * s, 0.6 * s, -0.4 * s);
  ctx.quadraticCurveTo(0, 0.2 * s, -0.6 * s, -0.4 * s);
  ctx.moveTo(0.15 * s, -0.4 * s);
  ctx.arc(0, -0.4 * s, 0.15 * s, 0, Math.PI * 2);
});
