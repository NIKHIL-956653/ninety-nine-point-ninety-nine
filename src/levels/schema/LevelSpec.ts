import type { AppServerConfig, GpuWorkerConfig } from '../../engine/nodes/AppServerNode';
import type { ClientConfig } from '../../engine/nodes/ClientNode';
import type { AuthoritativeConfig, ResolverConfig } from '../../engine/nodes/DnsNodes';
import type { SinkConfig } from '../../engine/nodes/ExternalNodes';
import type { AuthGateConfig } from '../../engine/nodes/GateNodes';
import type { LoadBalancerConfig, StaticRouterConfig } from '../../engine/nodes/LoadBalancerNode';
import type { NodeConfig } from '../../engine/nodes/NodeBase';
import type { ColumnarConfig, DocumentDbConfig } from '../../engine/nodes/NoSqlNodes';
import type { SqlDbConfig } from '../../engine/nodes/SqlDbNode';
import type { SlaLine, SlaSpec } from './SlaSpec';
import type { MixEntry, WaveSpec } from './WaveSpec';

/** A level is data: the board that breaks, what the player may use, the traffic, the chaos, the SLA, and a proof. */

interface Placed {
  id: string;
  /** Board position in world units (24 per grid cell). */
  x: number;
  y: number;
  /** Name shown on the card. Defaults to the node type's name. */
  label?: string;
}

export type NodeSpec =
  | (Placed & { type: 'client'; config?: Omit<ClientConfig, 'id'> })
  | (Placed & { type: 'app-server'; config: Omit<AppServerConfig, 'id'> })
  | (Placed & { type: 'gpu-worker'; config: Omit<GpuWorkerConfig, 'id'> })
  | (Placed & { type: 'sql-db'; config: Omit<SqlDbConfig, 'id'> })
  | (Placed & { type: 'document-db'; config: Omit<DocumentDbConfig, 'id'> })
  | (Placed & { type: 'key-value' | 'graph-db'; config: Omit<NodeConfig, 'id' | 'type' | 'workerThreads' | 'baseLatencyMs'> })
  | (Placed & { type: 'columnar'; config: Omit<ColumnarConfig, 'id'> })
  | (Placed & { type: 'load-balancer'; config: Omit<LoadBalancerConfig, 'id'> })
  | (Placed & { type: 'static-router'; config: Omit<StaticRouterConfig, 'id'> })
  | (Placed & { type: 'auth-gate'; config: Omit<AuthGateConfig, 'id'> })
  | (Placed & { type: 'dns-resolver'; config: Omit<ResolverConfig, 'id'> })
  | (Placed & { type: 'dns-root' | 'dns-tld'; config: Omit<ResolverConfig, 'id' | 'cache'> })
  | (Placed & { type: 'dns-auth'; config: Omit<AuthoritativeConfig, 'id'> })
  | (Placed & { type: 'sink'; config: Omit<SinkConfig, 'id'> });
export type NodeType = NodeSpec['type'];

export interface LinkSpec {
  from: string;
  to: string;
  /** One-way latency. Default: a local link, 2 ms. */
  latencyMs?: number;
  /** When set, payload bytes add transit time. */
  bandwidthMbps?: number;
  /** Encrypted in transit. Default false: plain HTTP, readable by anyone on the wire. */
  tls?: boolean;
  /** A tap, not a traffic wire: the sink at `to` sees what passes through `from`. Pre-placed by levels. */
  tap?: boolean;
}

export interface BoardSpec {
  nodes: NodeSpec[];
  links: LinkSpec[];
}

interface ChaosTiming {
  /** Seconds from Start Traffic. */
  at: number;
  durationS: number;
  /** Shown on the Chaos Timeline once revealed. */
  label: string;
  /** The skull at 50%: hidden until it has fired once. */
  boss?: boolean;
}

/** One scripted disaster (blueprint 2.7). Each later phase adds its event types to this union. `target` is a client id (default: every source) or a node id. */
export type ChaosEntry = ChaosTiming &
  (
    | { type: 'trafficSpike'; multiplier: number; target?: string }
    /** Replaces the request mix for the window; `multiplier` scales the total rate with it. */
    | { type: 'mixShift'; mix: MixEntry[]; multiplier?: number; target?: string }
    /** Requests for keys firstKey..lastKey arrive `multiplier` times as often. */
    | { type: 'keySurge'; firstKey: number; lastKey: number; multiplier: number; target?: string }
    /**
     * A node is dead for durationS: `target` by id, or the `nth` node of type `ofType` on the board as the player built it.
     * `silent`: it also stops answering, so traffic sent to it times out instead of being refused.
     */
    | { type: 'nodeCrash'; target?: string; ofType?: NodeType; nth?: number; silent?: boolean }
    /** Wires get `addMs` slower for the window (a TLD having a bad day). */
    | { type: 'latencyInject'; links: { from: string; to: string }[]; addMs: number }
    /** A node's error rate is replaced for the window (a bad deploy). */
    | { type: 'errorInject'; target: string; errorRate: number }
    /** A sniffer sink (target) is switched on for the window. */
    | { type: 'snifferTap'; target: string }
    /** The server moves: the zone gets its new address at once, the old one still answers for durationS, and every cache keeps the old one for its TTL. */
    | { type: 'dnsIpChange'; target: string }
    /** A table in database `target` gains `rows` evenly over the window: an import, a signup campaign. */
    | { type: 'tableGrowth'; target: string; table: string; rows: number }
    /** One row of `table` is deleted with exactly these rows under it per child table: the celebrity (level 2.5). */
    | { type: 'bigDelete'; target: string; table: string; children: Record<string, number> }
    /** ALTER TABLE adds `column` to `table` in database `target`: a 20 s lock, or a copy of durationS with Online Migration on. */
    | { type: 'schemaChange'; target: string; table: string; column: string }
  );
export type ChaosType = ChaosEntry['type'];

/** A tick-stamped player action. Replays and reference solutions are lists of these. */
export type Action = { tick: number; nodeId: string } & (
  | { type: 'optimizeCode' }
  /** Mid-run vertical scaling. An app server restarts for 5 s; a database changes live. */
  | { type: 'setTier'; tier: string; monthlyCost: number }
  | { type: 'addIndex' }
  /** Live settings on a node (routes, caches, TTL, zone records, redirect type ...), applied at once with no restart. */
  | { type: 'reconfigure'; patch: Record<string, unknown> }
);
export type ActionType = Action['type'];

/** What the Schema panel lets the player change on a database: keys and indexes, constraints, delete rules, the named fixes, Async Delete. */
export type SchemaTool = 'keys' | 'constraints' | 'onDelete' | 'fixes' | 'asyncDelete' | 'migration';

export interface ToolboxSpec {
  /** Node types the player may place. */
  nodes: NodeType[];
  actions: ActionType[];
  schema?: SchemaTool[];
}

/** The level's own proof that it can be won. */
export interface SolutionSpec {
  /** The fixed topology, when it differs from the starting board. */
  board?: BoardSpec;
  actions: Action[];
}

export interface LevelSpec {
  /** "world.level", e.g. "0.1". Also seeds the run, together with the attempt number. */
  id: string;
  world: number;
  title: string;
  /** The only words the player reads: two lines. */
  brief: readonly [string, string];
  durationS: number;
  board: BoardSpec;
  toolbox: ToolboxSpec;
  wave: WaveSpec;
  chaos: ChaosEntry[];
  sla: SlaSpec;
  /** SLA lines the untouched board must fail on. The validator checks the lesson is really there. */
  brokenFailsOn: SlaLine[];
  solution: SolutionSpec;
}
