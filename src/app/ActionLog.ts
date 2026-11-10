import type { Action } from '../levels/schema/LevelSpec';

/**
 * Every player action, stamped with the tick it happened on. A run is a seed plus this log,
 * so replaying the log replays the run exactly (blueprint, "Replays").
 */
export class ActionLog {
  private entries: Action[] = [];

  /** In tick order; actions on the same tick keep the order they were made in. */
  get actions(): readonly Action[] {
    return this.entries;
  }

  record(action: Action): void {
    const after = this.entries.findIndex((entry) => entry.tick > action.tick);
    this.entries.splice(after < 0 ? this.entries.length : after, 0, action);
  }

  /** A retry keeps what was set up before Start Traffic and drops what was done mid-run. */
  keepBuildPhase(): void {
    this.entries = this.entries.filter((entry) => entry.tick === 0);
  }

  /** Drops every action aimed at a node that has been removed from the board. */
  forget(nodeId: string): void {
    this.entries = this.entries.filter((entry) => entry.nodeId !== nodeId);
  }

  /** Removes and returns the most recent action, for undo. */
  pop(): Action | undefined {
    return this.entries.pop();
  }

  clear(): void {
    this.entries = [];
  }

  toJSON(): Action[] {
    return this.entries.map((entry) => ({ ...entry }));
  }

  static from(actions: readonly Action[]): ActionLog {
    const log = new ActionLog();
    for (const action of actions) log.record({ ...action });
    return log;
  }
}
