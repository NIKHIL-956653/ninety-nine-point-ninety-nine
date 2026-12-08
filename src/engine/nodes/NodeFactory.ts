import type { NodeSpec } from '../../levels/schema/LevelSpec';
import type { EventSink } from '../metrics/LogEvents';
import { AppServerNode, GpuWorkerNode } from './AppServerNode';
import { DnsAuthoritativeNode, DnsResolverNode, DnsServerNode } from './DnsNodes';
import { SinkNode } from './ExternalNodes';
import { AuthGateNode } from './GateNodes';
import { LoadBalancerNode, StaticRouterNode } from './LoadBalancerNode';
import type { NodeBase } from './NodeBase';
import { ColumnarNode, DocumentDbNode, GraphDbNode, KeyValueNode } from './NoSqlNodes';
import { Dataset, SqlDbNode } from './SqlDbNode';

/** A board entry that becomes a queueing node. Traffic sources are built by the Topology, which owns the wave. */
export type ServerSpec = Exclude<NodeSpec, { type: 'client' }>;

/** What nodes on one board share: the datasets their stores hold copies of. */
export class Shared {
  /** Node id → the address it answers at (blueprint 1.1: a migration changes it), and its type. */
  readonly addresses = new Map<string, string>();
  /** An old address a node still answers at, during a migration's grace period. */
  readonly aliases = new Map<string, string>();
  readonly types = new Map<string, string>();
  private readonly datasets = new Map<string, Dataset>();

  dataset(name: string | undefined): Dataset | undefined {
    if (name === undefined) return undefined;
    const dataset = this.datasets.get(name) ?? new Dataset();
    this.datasets.set(name, dataset);
    return dataset;
  }
}

/** Node type → live instance. Every node type added in later phases gets its case here. */
export function createNode(spec: ServerSpec, sink: EventSink | undefined, shared: Shared): NodeBase {
  const id = spec.id;
  switch (spec.type) {
    case 'app-server':
      return new AppServerNode({ ...spec.config, id }, sink);
    case 'gpu-worker':
      return new GpuWorkerNode({ ...spec.config, id }, sink);
    case 'document-db':
      return new DocumentDbNode({ ...spec.config, id }, sink);
    case 'key-value':
      return new KeyValueNode({ ...spec.config, id }, sink);
    case 'columnar':
      return new ColumnarNode({ ...spec.config, id }, sink);
    case 'graph-db':
      return new GraphDbNode({ ...spec.config, id }, sink);
    case 'sql-db':
      return new SqlDbNode({ ...spec.config, id }, sink, shared.dataset(spec.config.dataset));
    case 'load-balancer':
      return new LoadBalancerNode({ ...spec.config, id }, sink);
    case 'static-router':
      return new StaticRouterNode({ ...spec.config, id }, sink);
    case 'auth-gate':
      return new AuthGateNode({ ...spec.config, id }, sink);
    case 'dns-resolver':
      return new DnsResolverNode({ ...spec.config, id }, sink);
    case 'dns-root':
    case 'dns-tld':
      return new DnsServerNode(spec.type, { ...spec.config, id }, sink);
    case 'dns-auth':
      return new DnsAuthoritativeNode({ ...spec.config, id }, sink, shared);
    case 'sink':
      return new SinkNode({ ...spec.config, id }, sink);
  }
}
