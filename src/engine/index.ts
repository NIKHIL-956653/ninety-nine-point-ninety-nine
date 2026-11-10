import type { LevelSpec } from '../levels/schema/LevelSpec';
import { Simulation, type SimulationOptions } from './core/Simulation';

/** The engine's front door. Everything behind it is pure: no DOM, no wall clock, no unseeded randomness. */

export { Simulation, type SimulationOptions } from './core/Simulation';
export type { Verdict } from './metrics/Sla';

/** A fresh attempt at a level, paused at tick 0. Call step() once per tick, or run() to play it out headless. */
export function createSimulation(level: LevelSpec, options?: SimulationOptions): Simulation {
  return new Simulation(level, options);
}
