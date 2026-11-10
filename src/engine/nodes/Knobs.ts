/** Live settings (World 1): knobs a node can change mid-run without a restart, patched from the Inspector as a replayable action. */
export interface Reconfigurable {
  reconfigure(patch: Record<string, unknown>): void;
}

export const isReconfigurable = (node: object): node is Reconfigurable => 'reconfigure' in node;

/** Copies the keys of `patch` that `keys` allows onto `target`. */
export function assignKnobs<T extends object>(target: T, patch: Record<string, unknown>, keys: readonly (keyof T & string)[]): void {
  for (const key of keys) if (key in patch) (target as Record<string, unknown>)[key] = patch[key];
}
