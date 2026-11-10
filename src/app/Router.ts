import { secondsToTicks } from '../engine/core/Tick';
import { CAMPAIGN, WORLDS } from '../levels/campaign';
import type { LevelSpec } from '../levels/schema/LevelSpec';
import { LevelIntro } from '../ui/screens/LevelIntro';
import { PostMortem } from '../ui/screens/PostMortem';
import { WorldMap } from '../ui/screens/WorldMap';
import { EventBus } from './EventBus';
import { GameSession } from './GameSession';
import type { Progress } from './Progress';

/** Screens (blueprint, section 4): the World Map at `#/`, a level at `#/level/<id>`. The URL is the state, so Back works. */
export class Router {
  private session: GameSession | undefined;

  constructor(private readonly board: HTMLElement, private readonly screen: HTMLElement, private readonly progress: Progress) {}

  start(): void {
    window.addEventListener('hashchange', () => this.route());
    this.route();
  }

  private route(): void {
    const id = /^#\/level\/(.+)$/.exec(location.hash)?.[1];
    const level = CAMPAIGN.find((candidate) => candidate.id === id);
    if (level && this.progress.unlocked(CAMPAIGN, level.id)) this.openLevel(level);
    else if (location.hash === '#/' || location.hash === '') this.openMap();
    else location.hash = '#/';
  }

  private close(): void {
    this.session?.dispose();
    this.session = undefined;
    this.screen.replaceChildren();
  }

  private openMap(): void {
    this.close();
    this.screen.replaceChildren(new WorldMap(CAMPAIGN, WORLDS, this.progress, (id) => (location.hash = `#/level/${id}`)).element);
  }

  private openLevel(level: LevelSpec): void {
    if (this.session?.level === level) return;
    this.close();
    const bus = new EventBus();
    const session = new GameSession(level, this.board, bus, { bossSeen: this.progress.bossSeen(level.id) });
    this.session = session;
    const next = CAMPAIGN[CAMPAIGN.indexOf(level) + 1];
    const boss = level.chaos.find((entry) => entry.boss);

    this.screen.replaceChildren(new LevelIntro(level, () => this.screen.replaceChildren()).element);
    bus.on('tick', (tick) => boss && tick >= secondsToTicks(boss.at) && this.progress.seeBoss(level.id));
    bus.on('verdict', (verdict) => {
      this.progress.record(level.id, verdict);
      const actions = {
        retry: () => bus.emit('command', { type: 'retry' }),
        map: () => bus.emit('command', { type: 'exit' }),
        ...(next && this.progress.unlocked(CAMPAIGN, next.id) && { next: () => bus.emit('command', { type: 'next' }) }),
      };
      this.screen.replaceChildren(new PostMortem(level, verdict, session.sim.sla.breaches, actions).element);
    });
    bus.on('command', (command) => {
      if (command.type === 'retry') this.screen.replaceChildren();
      else if (command.type === 'exit') location.hash = '#/';
      else if (command.type === 'next' && next) location.hash = `#/level/${next.id}`;
    });
  }
}
