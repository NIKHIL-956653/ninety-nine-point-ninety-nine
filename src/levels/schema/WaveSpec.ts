import type { RequestKind } from '../../engine/core/Request';
import type { Plan } from '../../engine/data/QueryCost';

/** One point on the traffic curve. Rates between keyframes are linearly interpolated; the last one holds. */
export interface WaveKeyframe {
  /** Seconds from Start Traffic. */
  t: number;
  /** Requests per second. */
  rps: number;
}

/** One slice of the request mix. Shares across a wave's mix must sum to 1. */
export interface MixEntry {
  kind: RequestKind;
  share: number;
  /** Method + path label, e.g. "GET /users/{id}". Omit where endpoints do not matter yet. */
  endpoint?: string;
  /** Request payload in bytes. */
  bytes?: number;
  /** CPU time one of these costs an app server, when it is more than a plain request (a photo filter: 400). */
  cpuMs?: number;
  /** Database reads its handler makes. Default 1; 0 for work that never touches the store. */
  dbReads?: number;
  /** Who is asking, for an Auth Gate. Default 'user'. */
  auth?: 'none' | 'user' | 'admin';
  /** Host name, where the level has DNS: "app.alienbank.com". */
  host?: string;
  /** Body encoding of a request with a body. Default 'json'. */
  contentType?: 'json' | 'form';
  /** A write that sends only the fields it changes. A "replace" handler nulls the rest. */
  partial?: boolean;
  /** Carries a username and password (a login). */
  credentials?: boolean;
  /** Where the caller is, for Geo routing. */
  region?: string;
  /** The tables its handler touches in a database with a schema (World 2), and the plan it runs instead once a named fix is applied. */
  query?: Plan;
  queryWith?: Record<string, Plan>;
  /** Fields the write carries beyond the table's columns (a new feature's field): a table without them rejects the row. */
  fields?: string[];
  /** Rows an aggregate reads (a columnar query), and the depth and fan-out of a graph traversal. */
  scanRows?: number;
  depth?: number;
  fanout?: number;
  /** A write that must be atomic (a payment): a store without transactions lands it twice when two overlap. */
  transactional?: boolean;
  /** Not the users' traffic: an admin script, a batch job. It is drawn and routed but never scored. */
  unscored?: boolean;
}

export interface WaveSpec {
  /** In ascending time order. */
  keyframes: WaveKeyframe[];
  mix: MixEntry[];
}
