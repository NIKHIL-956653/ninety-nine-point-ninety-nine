import { BoardView } from '../src/canvas/BoardView';
import { DEFAULT_PALETTE } from '../src/canvas/Palette';
import { createSimulation } from '../src/engine/index';
import type { BoardSpec, LevelSpec, NodeSpec } from '../src/levels/schema/LevelSpec';

/**
 * Phase 2 benchmark (blueprint section 5): 100 nodes and about 5,000 live particles, measured for
 * ten seconds. Open /bench.html with the dev server running; the result is printed on the page.
 * Target: 60 fps on an integrated GPU.
 */

const COLUMNS = 10;
const ROWS = 10;
const SOURCES = 5;
const SECONDS = 10;

/** Ten columns of ten app servers; each row is a chain, and every other row is fed by a source. */
function benchBoard(): BoardSpec {
  const nodes: NodeSpec[] = [];
  const links: BoardSpec['links'] = [];
  for (let row = 0; row < ROWS; row++) {
    for (let column = 0; column < COLUMNS; column++) {
      nodes.push({ id: `n${row}-${column}`, type: 'app-server', x: 480 + column * 288, y: 240 + row * 168, config: { tier: '2XL', monthlyCost: 0, errorRate: 0.01 } });
      if (column > 0) links.push({ from: `n${row}-${column - 1}`, to: `n${row}-${column}` });
    }
  }
  for (let source = 0; source < SOURCES; source++) {
    nodes.push({ id: `s${source}`, type: 'client', x: 192, y: 240 + source * 2 * 168, config: { share: 1 / SOURCES } });
    links.push({ from: `s${source}`, to: `n${source * 2}-0` });
  }
  return { nodes, links };
}

const level: LevelSpec = {
  id: 'bench',
  world: 0,
  title: 'Particle benchmark',
  brief: ['', ''],
  durationS: 600,
  board: benchBoard(),
  toolbox: { nodes: [], actions: [] },
  // 800 particles a second, each making 20 wire crossings of about a third of a second: a little over 5,000 in the air.
  wave: { keyframes: [{ t: 0, rps: 800 }], mix: [{ kind: 'read', share: 0.8 }, { kind: 'write', share: 0.2 }] },
  chaos: [],
  sla: { latency: { percentile: 0.99, maxMs: 1000 }, availability: 0.9, budget: 1e9 },
  brokenFailsOn: [],
  solution: { actions: [] },
};

const element = document.querySelector<HTMLElement>('#board');
const output = document.querySelector<HTMLElement>('#result');
if (!element || !output) throw new Error('bench.html is missing #board or #result');
const result: HTMLElement = output;

const sim = createSimulation(level);
const noEdits = { cards: () => [], editable: () => false, canConnect: () => false, connect: () => undefined, move: () => undefined, removeNode: () => undefined, removeWire: () => undefined, select: () => undefined,
    selectWire: () => undefined, command: () => undefined };
const view = new BoardView(element, DEFAULT_PALETTE, noEdits, () => sim.topology);

const frames: number[] = [];
let last = performance.now();
let owed = 0;
let peakParticles = 0;
const began = last;

function frame(now: number): void {
  const elapsed = Math.min(250, now - last);
  last = now;
  for (owed += elapsed; owed >= 50; owed -= 50) {
    const tickStart = sim.tick * 50;
    sim.step();
    view.ingest(sim, tickStart);
  }
  view.render(sim, elapsed);
  peakParticles = Math.max(peakParticles, view.liveParticles);
  if (now - began > 2000) frames.push(elapsed); // the first two seconds fill the board
  if (now - began < (SECONDS + 2) * 1000) return void requestAnimationFrame(frame);

  frames.sort((a, b) => a - b);
  const mean = frames.reduce((sum, ms) => sum + ms, 0) / frames.length;
  const p95 = frames[Math.floor(frames.length * 0.95)] ?? 0;
  const summary = { fps: Math.round(1000 / mean), meanFrameMs: +mean.toFixed(2), p95FrameMs: +p95.toFixed(2), nodes: sim.topology.nodes.size, peakParticles };
  result.textContent = JSON.stringify(summary);
  console.log('bench', JSON.stringify(summary));
}
requestAnimationFrame(frame);
