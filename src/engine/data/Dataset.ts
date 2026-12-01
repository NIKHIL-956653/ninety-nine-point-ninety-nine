import type { Request } from '../core/Request';

/**
 * One logical dataset, however many stores hold a copy (World 0's two ledgers). `latest[k]` is the
 * newest committed version of key k anywhere; a store that has not seen it is stale for that key.
 */
export class Dataset {
  readonly latest: Uint32Array;
  constructor(readonly keys = 10_000) {
    this.latest = new Uint32Array(keys);
  }
}

/** One store's copy: the version of each key it holds, and what it finds when it serves against the shared truth. */
export class Copy {
  private readonly versions: Uint32Array;

  constructor(private readonly data: Dataset) {
    this.versions = new Uint32Array(data.keys);
  }

  /**
   * Commits the writes this store served and counts what went wrong: a read of a key another
   * store had already changed, and a write (a withdrawal) against a balance already out of date.
   */
  commit(served: readonly { request: Request }[]): { inconsistentReads: number; doubleSpends: number } {
    const { data, versions } = this;
    let [inconsistentReads, doubleSpends] = [0, 0];
    for (const { request } of served) {
      const key = ((request.key ?? 1) - 1) % data.keys;
      const behind = (versions[key] ?? 0) < (data.latest[key] ?? 0);
      if (request.kind !== 'write') inconsistentReads += behind ? request.weight : 0;
      else {
        doubleSpends += behind ? request.weight : 0;
        versions[key] = data.latest[key] = (data.latest[key] ?? 0) + 1;
      }
    }
    return { inconsistentReads, doubleSpends };
  }
}
