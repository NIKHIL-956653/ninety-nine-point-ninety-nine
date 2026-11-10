import type { Verdict } from '../engine/index';
import type { LevelSpec } from '../levels/schema/LevelSpec';

/** What the player has done so far: best stars per level and which Chaos Bosses they have met. Kept in localStorage. */

const KEY = '99.99/progress/v1';

interface Saved {
  /** Best stars per level id. A level is in here only once it has been passed. */
  stars: Record<string, number>;
  /** Levels whose 50% boss has fired at least once, so the timeline can show it. */
  bosses: string[];
}

/** The slice of Storage this needs, so tests and private-mode browsers can pass their own. */
export type Store = Pick<Storage, 'getItem' | 'setItem'>;

const memory = (): Store => {
  const items = new Map<string, string>();
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
};

export class Progress {
  private saved: Saved = { stars: {}, bosses: [] };

  constructor(private readonly store: Store = memory()) {
    try {
      const parsed = JSON.parse(store.getItem(KEY) ?? 'null') as Partial<Saved> | null;
      this.saved = { stars: { ...parsed?.stars }, bosses: [...(parsed?.bosses ?? [])] };
    } catch {
      // A corrupt or unreadable save starts over rather than blocking the game.
    }
  }

  /** The browser's storage when it is usable, memory when it is not. */
  static browser(): Progress {
    try {
      return new Progress(window.localStorage);
    } catch {
      return new Progress();
    }
  }

  /** Best stars on a passed level; undefined if it has never been passed. */
  stars(levelId: string): number | undefined {
    return this.saved.stars[levelId];
  }

  /** Keeps a passing verdict if it beats the best so far. A fail changes nothing. */
  record(levelId: string, verdict: Verdict): void {
    if (!verdict.pass || verdict.stars <= (this.stars(levelId) ?? 0)) return;
    this.saved.stars[levelId] = verdict.stars;
    this.save();
  }

  /** The first level is always open; every other opens when the one before it is passed. */
  unlocked(campaign: readonly LevelSpec[], levelId: string): boolean {
    const index = campaign.findIndex((level) => level.id === levelId);
    const before = campaign[index - 1];
    return index === 0 || (before !== undefined && this.stars(before.id) !== undefined);
  }

  bossSeen(levelId: string): boolean {
    return this.saved.bosses.includes(levelId);
  }

  seeBoss(levelId: string): void {
    if (this.bossSeen(levelId)) return;
    this.saved.bosses.push(levelId);
    this.save();
  }

  private save(): void {
    try {
      this.store.setItem(KEY, JSON.stringify(this.saved));
    } catch {
      // Storage full or blocked: progress lasts for this visit only.
    }
  }
}
