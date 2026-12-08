import { type Request, Status } from '../core/Request';
import { splitEndpoint } from '../core/Status';

/**
 * An App Server's route table (World 1): which endpoints it handles, how a handler treats a body,
 * what it sends back, and who may call it. 404, 405 and 400 are decided here, at the door.
 */

export type Semantics = 'replace' | 'merge' | 'reject-partial';
export type ContentType = 'json' | 'form';

export interface Route {
  /** Method + path, e.g. "GET /users/{id}". */
  endpoint: string;
  /** False: this handler answers by itself and makes no downstream call. Default true. */
  downstream?: boolean;
  /** The store this handler calls, when the server is wired to more than one (World 3: feeds to documents, payments to SQL). */
  store?: string;
  /** How a write with a partial body is applied. Default: PUT replaces, anything else merges. */
  semantics?: Semantics;
  /** Rows the full result holds; the response carries ROW_BYTES each. */
  rows?: number;
  /** Rows per page when paginated: the response and the scan shrink to a page. */
  pageSize?: number;
  /** Who should be allowed to call this. The server does not check; a gate in front of it should. */
  requires?: 'user' | 'admin';
}

/** One row of a result, on the wire. */
export const ROW_BYTES = 100;
/** A handler that reads its body in one encoding returns 400 for another. */
const WITH_BODY = new Set(['POST', 'PUT', 'PATCH']);

export class RouteTable {
  constructor(
    public routes: Route[],
    /** Body encodings the handlers read. Undefined: any. */
    public accepts: ContentType[] | undefined,
  ) {}

  /** An empty table handles everything and passes it downstream. */
  match(request: Request): Route | undefined {
    return this.routes.find((route) => route.endpoint === request.endpoint);
  }

  handles(endpoint: string): boolean {
    return this.routes.length === 0 || this.routes.some((route) => route.endpoint === endpoint);
  }

  /** The status this table bounces a request with at the door, or undefined if a handler takes it. */
  refusal(request: Request): Status | undefined {
    const endpoint = request.endpoint;
    if (endpoint === undefined) return undefined;
    const [method, path] = splitEndpoint(endpoint);
    if (this.routes.length > 0 && !this.match(request)) {
      return this.routes.some((route) => splitEndpoint(route.endpoint)[1] === path) ? Status.MethodNotAllowed : Status.NotFound;
    }
    if (WITH_BODY.has(method) && this.accepts && !this.accepts.includes(request.mix?.contentType ?? 'json')) return Status.BadRequest;
    if (request.mix?.partial && this.semantics(request) === 'reject-partial') return Status.BadRequest;
    return undefined;
  }

  /** How this handler applies a write body. */
  semantics(request: Request): Semantics {
    const route = this.match(request);
    return route?.semantics ?? (splitEndpoint(route?.endpoint ?? request.endpoint ?? '')[0] === 'PUT' ? 'replace' : 'merge');
  }

  /** A partial body applied with replace semantics nulls every field it left out. */
  corrupts(request: Request): boolean {
    return request.mix?.partial === true && this.semantics(request) === 'replace';
  }

  /** Rows the response carries: the whole result, or one page of it. */
  rows(request: Request): number {
    const route = this.match(request);
    const rows = route?.rows ?? 0;
    return route?.pageSize === undefined ? rows : Math.min(rows, route.pageSize);
  }

  /** The caller lacks what the endpoint should require: a 200 here is a hole no gate closed. */
  unauthorized(request: Request): boolean {
    const requires = this.match(request)?.requires;
    const caller = request.mix?.auth ?? 'user';
    return requires !== undefined && (caller === 'none' || (requires === 'admin' && caller !== 'admin'));
  }
}
