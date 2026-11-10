import type { LevelSpec } from '../../../levels/schema/LevelSpec';
import type { MixEntry } from '../../../levels/schema/WaveSpec';

/** What a level's traffic will ever contain: the wave's mix and every mix a chaos event swaps in. Panels build their rows from it. */
export const allMixes = (level: LevelSpec): MixEntry[] => [...level.wave.mix, ...level.chaos.flatMap((entry) => (entry.type === 'mixShift' ? entry.mix : []))];

export const allEndpoints = (level: LevelSpec): string[] => [...new Set([...(level.sla.endpoints ?? []), ...allMixes(level).flatMap((entry) => (entry.endpoint ? [entry.endpoint] : []))])];

export const allHosts = (level: LevelSpec): string[] => [...new Set(allMixes(level).flatMap((entry) => (entry.host ? [entry.host] : [])))];

/** A `<select>` whose change emits its value; `set` moves it without firing. */
export function select(options: { value: string; label: string }[], onChange: (value: string) => void): HTMLSelectElement & { set(value: string): void } {
  const element = document.createElement('select') as HTMLSelectElement & { set(value: string): void };
  element.className = 'knob-select';
  for (const option of options) element.append(new Option(option.label, option.value));
  element.addEventListener('change', () => onChange(element.value));
  element.set = (value) => {
    if (element.value !== value && document.activeElement !== element) element.value = value;
  };
  return element;
}
