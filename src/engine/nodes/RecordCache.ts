/** DNS records by name with their expiry (blueprint 1.1): the same cache sits in a browser, an OS and a resolver. */

/** Browsers hold a record for at most a minute whatever the zone says. */
export const BROWSER_TTL_CAP_MS = 60_000;

interface Entry { address: string; expiresMs: number; ttlMs: number }

export class RecordCache {
  private readonly records = new Map<string, Entry>();

  get(name: string, nowMs: number): string | undefined { return this.lookup(name, nowMs)?.address; }

  /** A live record with the time it has left (what a cache downstream may keep it for) and the TTL it was issued with. */
  lookup(name: string, nowMs: number): { address: string; ttlMs: number; issuedMs: number } | undefined {
    const record = this.records.get(name);
    return record && nowMs < record.expiresMs ? { address: record.address, ttlMs: record.expiresMs - nowMs, issuedMs: record.ttlMs } : undefined;
  }

  put(name: string, address: string, ttlMs: number, nowMs: number): void {
    this.records.set(name, { address, expiresMs: nowMs + ttlMs, ttlMs });
  }

  flush(): void { this.records.clear(); }
}

