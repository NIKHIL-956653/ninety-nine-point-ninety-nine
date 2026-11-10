import type { Progress } from '../../app/Progress';
import type { LevelSpec } from '../../levels/schema/LevelSpec';
import { el } from '../dom';

/** The World Map: every level as a card, by world, with its best stars; locked ones wait for the level before them. */
export class WorldMap {
  readonly element: HTMLElement;

  constructor(campaign: readonly LevelSpec[], worlds: Record<number, string>, progress: Progress, open: (levelId: string) => void) {
    const byWorld = new Map<number, LevelSpec[]>();
    for (const level of campaign) byWorld.set(level.world, [...(byWorld.get(level.world) ?? []), level]);

    this.element = el(
      'div',
      { class: 'screen-map' },
      el('h1', { class: 'map-title' }, '99.99'),
      ...[...byWorld].map(([world, levels]) =>
        el(
          'section',
          { class: 'world' },
          el('h2', { class: 'world-title' }, `World ${world}  ·  ${worlds[world] ?? ''}`),
          el(
            'div',
            { class: 'world-levels' },
            ...levels.map((level) => {
              const stars = progress.stars(level.id);
              const unlocked = progress.unlocked(campaign, level.id);
              const card = el(
                'button',
                { class: `btn level-card${stars === undefined ? '' : ' passed'}`, type: 'button', disabled: !unlocked },
                el('span', { class: 'level-id' }, level.id),
                el('span', { class: 'level-name' }, level.title),
                el('span', { class: 'level-stars' }, unlocked ? (stars === undefined ? '☆☆☆' : '★'.repeat(stars) + '☆'.repeat(3 - stars)) : '🔒'),
              );
              card.addEventListener('click', () => open(level.id));
              return card;
            }),
          ),
        ),
      ),
    );
  }
}
