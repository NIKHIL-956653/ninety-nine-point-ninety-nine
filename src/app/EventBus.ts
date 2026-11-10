import type { Verdict } from '../engine/index';
import type { Action, NodeType } from '../levels/schema/LevelSpec';

/** The one typed channel between the UI and the game (blueprint section 4). The UI sends commands; the session announces state. */

export type Phase = 'build' | 'run' | 'done';
export type Speed = 1 | 2 | 4;

/** A player action before the session stamps it with the tick it happened on. */
export type Untimed<T> = T extends unknown ? Omit<T, 'tick'> : never;

/** What the player can ask for. */
export type Command =
  | { type: 'start' }
  | { type: 'togglePause' }
  | { type: 'speed'; speed: Speed }
  | { type: 'retry' }
  | { type: 'undo' }
  | { type: 'action'; action: Untimed<Action> }
  /** Build phase: a new node from the Toolbox, dropped at a screen point or (with none) in the middle of the view. */
  | { type: 'place'; nodeType: NodeType; clientX?: number; clientY?: number }
  /** Build phase: merges `patch` into a node's config. */
  | { type: 'configure'; nodeId: string; patch: Record<string, unknown> }
  /** Build phase: a wire's settings. */
  | { type: 'wire'; from: string; to: string; tls: boolean }
  /** Leave for the World Map, or go on to the next level. */
  | { type: 'exit' }
  | { type: 'next' };

export interface GameEvents {
  command: Command;
  /** The session moved between building, running and the verdict. */
  phase: Phase;
  /** A tick has run. The payload is the tick number. */
  tick: number;
  /** The selected node changed. */
  select: string | undefined;
  /** The selected wire changed. */
  wire: { from: string; to: string } | undefined;
  paused: boolean;
  speed: Speed;
  verdict: Verdict;
}

type Listener<T> = (payload: T) => void;

export class EventBus<Events extends object = GameEvents> {
  private readonly listeners = new Map<keyof Events, Set<Listener<never>>>();

  /** Subscribes. Returns a function that unsubscribes. */
  on<K extends keyof Events>(type: K, listener: Listener<Events[K]>): () => void {
    const set = this.listeners.get(type) ?? new Set();
    this.listeners.set(type, set);
    set.add(listener as Listener<never>);
    return () => set.delete(listener as Listener<never>);
  }

  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    for (const listener of this.listeners.get(type) ?? []) (listener as Listener<Events[K]>)(payload);
  }
}
