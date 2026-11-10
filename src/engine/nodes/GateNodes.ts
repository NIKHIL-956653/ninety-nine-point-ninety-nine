import type { Routing } from '../core/HopRouter';
import { type Request, Status } from '../core/Request';
import { type Reconfigurable, assignKnobs } from './Knobs';
import { type EventSink, NodeBase, type NodeConfig } from './NodeBase';

/** Gates: nodes that let a request through or bounce it at the door. The Auth Gate now; the RBAC gate and API Gateway join it later. */

export interface AuthGateConfig extends Omit<NodeConfig, 'type' | 'workerThreads' | 'baseLatencyMs' | 'errorRate' | 'degradationCurve'> {
  /** Endpoints that need a signed-in caller: anyone else gets 401. Empty: every endpoint does. */
  protect?: string[];
  /** Endpoints only an admin may call: a signed-in non-admin gets 403. */
  adminOnly?: string[];
}

/**
 * Authentication, then authorization: 401 for a caller who is not signed in, 403 for one who is
 * but lacks the role. Both are answered here, so nothing behind the gate spends a worker on them.
 */
export class AuthGateNode extends NodeBase implements Routing, Reconfigurable {
  readonly answers = false;
  protect: string[];
  adminOnly: string[];

  constructor(config: AuthGateConfig, sink?: EventSink) {
    const { protect = [], adminOnly = [], ...base } = config;
    super({ ...base, type: 'auth-gate', workerThreads: 10, baseLatencyMs: 1, errorRate: 0, degradationCurve: { knee: 0.8, kappa: 0 } }, sink);
    this.protect = protect;
    this.adminOnly = adminOnly;
  }

  /** Live settings: which endpoints need a login, and which need the admin role. */
  reconfigure(patch: Record<string, unknown>): void {
    assignKnobs(this, patch, ['protect', 'adminOnly']);
  }

  /** The status the gate bounces this request with, or undefined if it may pass. */
  verdict(request: Request): Status | undefined {
    const endpoint = request.endpoint ?? '';
    const caller = request.mix?.auth ?? 'user';
    const admin = this.adminOnly.includes(endpoint);
    const needsLogin = admin || this.protect.length === 0 || this.protect.includes(endpoint);
    if (needsLogin && caller === 'none') return Status.Unauthorized;
    return admin && caller !== 'admin' ? Status.Forbidden : undefined;
  }

  override accept(request: Request, nowMs: number): boolean {
    const bounce = this.alive && request.kind !== 'probe' ? this.verdict(request) : undefined;
    if (bounce === undefined) return super.accept(request, nowMs);
    request.complete(bounce, nowMs);
    return true;
  }

  route(_request: Request, targets: readonly string[]): string | undefined {
    return targets[0];
  }
}
