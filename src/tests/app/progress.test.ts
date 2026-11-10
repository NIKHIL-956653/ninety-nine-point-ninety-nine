import { describe, expect, it } from 'vitest';
import { Progress, type Store } from '../../app/Progress';
import type { Verdict } from '../../engine/index';
import { CAMPAIGN } from '../../levels/campaign';

const verdict = (pass: boolean, stars: Verdict['stars']): Verdict => ({ pass, stars, failed: [], meltdownTick: undefined, latencyMs: 0, availability: 1, bill: 0, errorBudgetLeft: 0, breachedWindows: 0 });

const store = (): Store & { items: Map<string, string> } => {
  const items = new Map<string, string>();
  return { items, getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
};

describe('Progress', () => {
  it('opens the first level only, then each level as the one before it is passed', () => {
    const progress = new Progress(store());
    expect(progress.unlocked(CAMPAIGN, '0.1')).toBe(true);
    expect(progress.unlocked(CAMPAIGN, '0.2')).toBe(false);
    progress.record('0.1', verdict(true, 1));
    expect(progress.unlocked(CAMPAIGN, '0.2')).toBe(true);
    expect(progress.unlocked(CAMPAIGN, '0.3')).toBe(false);
  });

  it('keeps the best stars and ignores fails', () => {
    const progress = new Progress(store());
    progress.record('0.1', verdict(true, 2));
    progress.record('0.1', verdict(true, 1));
    progress.record('0.1', verdict(false, 0));
    expect(progress.stars('0.1')).toBe(2);
    expect(progress.stars('0.2')).toBeUndefined();
  });

  it('survives a reload through the store, and starts over on a corrupt save', () => {
    const saved = store();
    const first = new Progress(saved);
    first.record('0.1', verdict(true, 3));
    first.seeBoss('0.1');
    const second = new Progress(saved);
    expect(second.stars('0.1')).toBe(3);
    expect(second.bossSeen('0.1')).toBe(true);
    expect(second.bossSeen('0.2')).toBe(false);

    const broken = store();
    broken.setItem('99.99/progress/v1', '{not json');
    expect(new Progress(broken).stars('0.1')).toBeUndefined();
  });
});
