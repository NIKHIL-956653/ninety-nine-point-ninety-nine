import type { EventBus, Phase, Speed } from '../../app/EventBus';
import { ticksToSeconds } from '../../engine/core/Tick';
import { clock, el } from '../dom';

/** Run controls (blueprint 3.5): Start Traffic, pause, 1x / 2x / 4x, retry, and the level clock. Everything goes out as a command on the bus. */

const SPEEDS: Speed[] = [1, 2, 4];

export class Controls {
  readonly element: HTMLElement;
  private readonly start = el('button', { class: 'btn primary', type: 'button' }, 'Start Traffic');
  private readonly pause = el('button', { class: 'btn', type: 'button', title: 'Space' }, 'Pause');
  private readonly retry = el('button', { class: 'btn', type: 'button' }, 'Retry');
  private readonly undo = el('button', { class: 'btn', type: 'button', title: 'Ctrl+Z' }, 'Undo');
  private readonly exit = el('button', { class: 'btn', type: 'button' }, 'Map');
  private readonly time = el('span', { class: 'controls-time' }, '0:00');
  private readonly speeds = SPEEDS.map((speed) => el('button', { class: 'btn speed', type: 'button', title: String(speed) }, `${speed}×`));

  constructor(bus: EventBus, private readonly durationS: number) {
    this.element = el('div', { class: 'controls' }, this.exit, this.undo, this.start, this.pause, ...this.speeds, this.retry, this.time);
    this.start.addEventListener('click', () => bus.emit('command', { type: 'start' }));
    this.pause.addEventListener('click', () => bus.emit('command', { type: 'togglePause' }));
    this.retry.addEventListener('click', () => bus.emit('command', { type: 'retry' }));
    this.undo.addEventListener('click', () => bus.emit('command', { type: 'undo' }));
    this.exit.addEventListener('click', () => bus.emit('command', { type: 'exit' }));
    this.speeds.forEach((button, i) => button.addEventListener('click', () => bus.emit('command', { type: 'speed', speed: SPEEDS[i] ?? 1 })));

    bus.on('phase', (phase) => this.setPhase(phase));
    bus.on('paused', (paused) => (this.pause.textContent = paused ? 'Resume' : 'Pause'));
    bus.on('speed', (speed) => this.speeds.forEach((button, i) => button.classList.toggle('active', SPEEDS[i] === speed)));
    bus.on('tick', (tick) => this.setTime(tick));
    this.setPhase('build');
    this.setTime(0);
    this.speeds[0]?.classList.add('active');
  }

  private setPhase(phase: Phase): void {
    this.start.hidden = this.undo.hidden = phase !== 'build';
    this.pause.hidden = phase !== 'run';
    this.retry.hidden = phase === 'build';
    if (phase === 'build') this.setTime(0);
  }

  private setTime(tick: number): void {
    this.time.textContent = `${clock(ticksToSeconds(tick))} / ${clock(this.durationS)}`;
  }
}
