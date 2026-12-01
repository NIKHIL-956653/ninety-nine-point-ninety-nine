import { BoardView } from '../canvas/BoardView';
import { internalName } from '../canvas/Internals';
import { nodeName } from '../canvas/NodeGlyphs';
import { readPalette } from '../canvas/Palette';
import { SINKS } from '../engine/core/Topology';
import { TICK_MS } from '../engine/core/Tick';
import { Simulation } from '../engine/index';
import type { Action, LevelSpec } from '../levels/schema/LevelSpec';
import { Hud } from '../ui/hud/Hud';
import { ConfigTab } from '../ui/inspector/ConfigTab';
import { GeneralTab } from '../ui/inspector/GeneralTab';
import { InsideTab } from '../ui/inspector/InsideTab';
import { Inspector } from '../ui/inspector/Inspector';
import { LogsTab } from '../ui/inspector/LogsTab';
import { ActionLog } from './ActionLog';
import { BoardEditor } from './BoardEditor';
import type { Command, EventBus, Phase } from './EventBus';
import { GameLoop } from './GameLoop';

/** One attempt at one level: the engine, the board and the HUD wired together, through build, run and verdict. */

/** `bossSeen`: the player has met this level's Chaos Boss before, so the timeline shows it from the start. */
export interface SessionOptions { bossSeen?: boolean }

export class GameSession {
  phase: Phase = 'build';
  /** The run in progress, or in the build phase a stopped preview of the current board. */
  sim: Simulation;
  private readonly editor: BoardEditor;
  private readonly log = new ActionLog();
  private readonly view: BoardView;
  private readonly hud: Hud;
  private readonly inspector: Inspector;
  private readonly loop = new GameLoop({ tick: () => this.tick(), render: (dt) => this.render(dt) });
  private readonly unsubscribe: () => void;
  /** Pausing mid-run forfeits the third star. */
  private everPaused = false;

  constructor(readonly level: LevelSpec, private readonly boardElement: HTMLElement, private readonly bus: EventBus, options: SessionOptions = {}) {
    const palette = readPalette();
    this.editor = new BoardEditor(level, () => this.rebuild());
    this.sim = new Simulation(level, { board: this.editor.board });
    const topology = (): Simulation['topology'] => this.sim.topology;
    const building = (): boolean => this.phase === 'build';
    this.view = new BoardView(
      boardElement,
      palette,
      {
        cards: () => [...topology().positions].map(([id, at]) => ({ id, x: at.x, y: at.y, canWireOut: !SINKS.has(topology().nodes.get(id)?.type ?? '') })),
        editable: building,
        canConnect: (from, to) => topology().canConnect(from, to).ok,
        connect: (from, to) => this.editor.connect(from, to),
        move: (id, x, y) => this.move(id, x, y),
        removeNode: (id) => topology().nodes.has(id) && this.removeNode(id),
        removeWire: (from, to) => this.editor.removeWire(from, to),
        select: (id) => bus.emit('select', id),
        selectWire: (wire) => bus.emit('wire', wire),
        command: (command) => bus.emit('command', command),
      },
      topology,
    );
    this.hud = new Hud(level, bus, palette, options.bossSeen ?? false);
    this.inspector = new Inspector('hud-inspector', bus, [new GeneralTab(nodeName), new ConfigTab(bus), new InsideTab(), new LogsTab()], {
      node: (id) => {
        const [place, node, client] = [topology().positions.get(id), topology().nodes.get(id), topology().clients.get(id)];
        return place && { id, name: place.label ?? internalName(node) ?? nodeName(node?.type ?? 'client'), node, client, sim: this.sim, level, phase: this.phase };
      },
      wire: (from, to) => {
        const link = topology().link(from, to);
        return link && { link, level, phase: this.phase };
      },
    });
    this.hud.bind(this.sim);
    this.unsubscribe = bus.on('command', (command) => this.handle(command));
    this.loop.paused = false;
    this.loop.start();
    bus.emit('phase', this.phase);
  }

  dispose(): void {
    this.loop.stop();
    this.unsubscribe();
    this.view.dispose();
    this.hud.dispose();
    this.inspector.dispose();
  }

  private handle(command: Command): void {
    const building = this.phase === 'build';
    if (command.type === 'start' && building) {
      this.sim = new Simulation(this.level, { board: this.editor.board, actions: this.log.actions });
      this.hud.bind(this.sim);
      this.view.reset();
      this.loop.reset();
      this.everPaused = false;
      this.setPhase('run');
    } else if (command.type === 'togglePause' && this.phase === 'run') {
      this.loop.paused = !this.loop.paused;
      this.everPaused = true;
      this.bus.emit('paused', this.loop.paused);
    } else if (command.type === 'speed') {
      this.loop.speed = command.speed;
      this.bus.emit('speed', command.speed);
    } else if (command.type === 'retry' && !building) {
      // Retry keeps the topology and everything set up before Start Traffic; the seed is the same, so the run is too.
      this.log.keepBuildPhase();
      this.loop.paused = false;
      this.bus.emit('paused', false);
      this.setPhase('build');
      this.rebuild();
    } else if (command.type === 'action' && this.phase !== 'done') {
      const action = { ...command.action, tick: building ? 0 : this.sim.tick } as Action;
      this.log.record(action);
      if (building) this.sim.apply(action);
      else this.sim.schedule(action);
    } else if (command.type === 'configure' && this.phase === 'run') {
      // Mid-run, a setting is a live change: applied at once, logged for the replay, no restart.
      const patch = 'frontDoor' in command.patch ? (command.patch.frontDoor as Record<string, unknown>) : command.patch;
      const action: Action = { tick: this.sim.tick, nodeId: command.nodeId, type: 'reconfigure', patch };
      this.log.record(action);
      this.sim.apply(action);
    } else if (building) this.build(command);
  }

  /** Build-phase edits. Each one rebuilds the preview through the editor. */
  private build(command: Command): void {
    if (command.type === 'undo') this.editor.undo();
    else if (command.type === 'configure') this.editor.configure(command.nodeId, command.patch);
    else if (command.type === 'wire') this.editor.setWire(command.from, command.to, command.tls);
    else if (command.type === 'place') {
      const [box, { camera }] = [this.boardElement.getBoundingClientRect(), this.view];
      const inside = command.clientX !== undefined && command.clientY !== undefined;
      const at = camera.screenToWorld(inside ? (command.clientX ?? 0) - box.left : camera.viewW / 2, inside ? (command.clientY ?? 0) - box.top : camera.viewH / 2);
      const id = this.editor.place(command.nodeType, at.x, at.y);
      if (id !== undefined) this.view.interaction.select(id);
    }
  }

  private setPhase(phase: Phase): void {
    [this.phase, this.loop.ticking] = [phase, phase === 'run'];
    this.bus.emit('phase', phase);
  }

  private removeNode(id: string): void {
    this.log.forget(id);
    this.editor.removeNode(id);
    this.bus.emit('select', undefined);
  }

  /** Dragging moves the card live; the board spec follows, without a rebuild per pixel. */
  private move(id: string, x: number, y: number): void {
    const place = this.sim.topology.positions.get(id);
    if (!this.editor.move(id, x, y) || !place) return;
    [place.x, place.y] = [x, y];
    this.sim.topology.version++;
  }

  /** Rebuilds the stopped preview from the board, with every build-phase action applied. */
  private rebuild(): void {
    this.sim = new Simulation(this.level, { board: this.editor.board });
    for (const action of this.log.actions) this.sim.apply(action);
    this.hud.bind(this.sim);
    this.view.reset();
  }

  private tick(): void {
    const tickStartMs = this.sim.tick * TICK_MS;
    this.sim.step();
    this.view.ingest(this.sim, tickStartMs);
    this.bus.emit('tick', this.sim.tick);
    if (!this.sim.done) return;
    this.setPhase('done');
    this.bus.emit('verdict', this.sim.verdict(this.everPaused));
  }

  private render(visualDt: number): void {
    this.view.render(this.sim, visualDt);
    this.hud.update(performance.now());
    this.inspector.update(performance.now());
  }
}
