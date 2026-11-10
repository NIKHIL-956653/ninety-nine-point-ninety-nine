import type { ChaosEntry } from '../../levels/schema/LevelSpec';
import { secondsToTicks } from '../core/Tick';
import type { EventSink } from '../metrics/LogEvents';
import { type ChaosContext, fireChaos } from './ChaosEvents';

/** Applies a level's chaos script at the exact tick (blueprint 2.7), and logs each event so the post-mortem can point at it. */
export class ChaosInjector {
  /** Everything that has fired, for the timeline and the post-mortem. */
  readonly fired: { tick: number; entry: ChaosEntry }[] = [];
  /** Entries not yet fired, soonest first. */
  private readonly script: { tick: number; entry: ChaosEntry }[];

  constructor(entries: readonly ChaosEntry[], private readonly context: ChaosContext, private readonly sink: EventSink = () => undefined) {
    this.script = entries.map((entry) => ({ tick: secondsToTicks(entry.at), entry })).sort((a, b) => a.tick - b.tick);
  }

  /** Fires every entry scheduled for this tick. Call first in the tick, before traffic spawns. */
  apply(tick: number): void {
    for (let next = this.script[0]; next && next.tick <= tick; next = this.script[0]) {
      this.script.shift();
      const { entry } = next;
      fireChaos(entry, tick, this.context);
      this.fired.push({ tick, entry });
      this.sink({ tick, nodeId: 'target' in entry && entry.target !== undefined ? entry.target : 'chaos', level: 'warn', code: 'CHAOS_EVENT', fields: { type: entry.type, label: entry.label } });
    }
  }
}
