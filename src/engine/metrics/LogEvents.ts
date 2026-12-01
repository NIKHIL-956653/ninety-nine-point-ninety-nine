/**
 * Structured events (blueprint 2.8). Every node emits these as things happen; the Logs tab and the
 * Log Debugger show them, so the logs the player reads are the run itself, not a script.
 */

export type LogLevel = 'info' | 'warn' | 'error';

/** The closed set of event codes. Later phases add theirs here. */
export const LOG_CODES = ['QUEUE_FULL', 'HEALTH_CHANGE', 'NODE_DOWN', 'NODE_UP', 'OOM', 'DISK_FULL', 'POOL_CHANGE', 'INTEGRITY', 'CHAOS_EVENT', 'TABLE_LOCK'] as const;
export type LogCode = (typeof LOG_CODES)[number];
export type LogFields = Record<string, number | string>;

export interface LogEvent {
  tick: number;
  /** The node that emitted it, or 'chaos' for the script. */
  nodeId: string;
  level: LogLevel;
  code: LogCode;
  fields: LogFields;
}
export type EventSink = (event: LogEvent) => void;

const round = (value: number | string | undefined): string => (typeof value === 'number' ? Math.round(value).toLocaleString('en-US') : String(value ?? '?'));

/** One line per code, filled from the event's fields. */
const TEMPLATES: Record<LogCode, (f: LogFields) => string> = {
  QUEUE_FULL: (f) => `queue reached ${round(f.depth)}/${round(f.max)}, shed ${round(f.count)}`,
  HEALTH_CHANGE: (f) => `health ${f.from} -> ${f.to}`,
  NODE_DOWN: (f) => `down for ${round(Number(f.downMs) / 1000)} s, dropped ${round(f.dropped)} queued`,
  NODE_UP: () => 'back up, queue empty',
  OOM: (f) => `out of memory, dropped ${round(f.dropped)} queued`,
  DISK_FULL: () => 'disk full, writes failing',
  POOL_CHANGE: (f) => `${f.target} ${f.to}`,
  INTEGRITY: (f) => `${f.counter} +${round(f.count)}`,
  CHAOS_EVENT: (f) => String(f.label ?? f.type),
  TABLE_LOCK: (f) => `${f.table} locked ${round(f.ms)} ms: cascade of ${round(f.rows)} rows`,
};

/** The human-readable line for an event. */
export const describeEvent = (event: LogEvent): string => TEMPLATES[event.code](event.fields);
