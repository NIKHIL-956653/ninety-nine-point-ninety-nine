/** The four hard lines of a level's SLA. A run passes only if it holds all of them. */
export type SlaLine = 'latency' | 'availability' | 'budget' | 'integrity';

export interface SlaSpec {
  /** Level-wide latency target, e.g. p99 <= 1,500 ms is { percentile: 0.99, maxMs: 1500 }. */
  latency: { percentile: number; maxMs: number };
  /** Minimum share of requests that must succeed, e.g. 0.99. */
  availability: number;
  /** Maximum time-weighted bill, in $ per month. */
  budget: number;
  /** Integrity counters and the most each may reach, e.g. { staleReads: 0 }. */
  integrity?: Record<string, number>;
  /** Endpoints the brief lists as functional requirements: a 4xx on these counts as a failure. */
  endpoints?: string[];
}
