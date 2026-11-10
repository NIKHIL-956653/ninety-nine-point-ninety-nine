/** Integrity counters as they read on the SLA card and the level intro, and how their values are written. */
const NAMES: Record<string, string> = {
  inconsistentReads: 'Inconsistent reads',
  doubleSpends: 'Double spends',
  plaintextWires: 'Plain-HTTP wires',
  corruptRecords: 'Corrupt records',
  leakedCredentials: 'Leaked credentials',
  takeovers: 'Account takeovers',
  unauthorizedAccess: 'Unauthorized 200s',
  dbBotHits: 'Bot hits on the database',
  leakedHostnames: 'Leaked hostnames',
  peakWireUtilization: 'Peak wire utilization',
};

/** Counters that are a percentage of something, not a tally. */
const PERCENT = new Set(['peakWireUtilization']);

export const counterName = (counter: string): string => NAMES[counter] ?? counter.replace(/([A-Z])/g, ' $1').toLowerCase().replace(/^./, (c) => c.toUpperCase());

export const counterValue = (counter: string, value: number): string => `${Math.round(value)}${PERCENT.has(counter) ? '%' : ''}`;

/** The SLA line for a counter: "0", or "≤ 80%". */
export const counterLimit = (counter: string, limit: number): string => (limit === 0 ? '0' : `≤ ${counterValue(counter, limit)}`);
