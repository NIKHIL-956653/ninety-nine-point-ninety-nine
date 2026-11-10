import type { AppTier } from '../../../engine/nodes/AppServerNode';
import type { ContentType } from '../../../engine/nodes/RouteTable';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 1.3 Endpoint = Method + Path. Concept: REST endpoints, HTTP methods, Content-Type, and 404 / 405 /
 * 400 as client errors that no number of servers can fix.
 *
 * Broken board: the client speaks five endpoints; the route table knows one. Three quarters of
 * the particles bounce orange at the door while the server sits idle.
 */

const USERS = 'GET /users';
export const ENDPOINTS = [USERS, 'GET /users/{id}', 'POST /users', 'PATCH /users/{id}', 'DELETE /orders/{id}', 'PUT /users/{id}'] as const;

const read = (endpoint: string, share: number): MixEntry => ({ kind: 'read', share, endpoint });
const write = (endpoint: string, share: number, contentType: ContentType = 'json'): MixEntry => ({ kind: 'write', share, endpoint, contentType });

const launch: MixEntry[] = [read(USERS, 0.25), read('GET /users/{id}', 0.35), write('POST /users', 0.15), write('PATCH /users/{id}', 0.15), write('DELETE /orders/{id}', 0.1)];
/** Mobile app v2: PUT arrives, and its bodies are form-encoded. */
const v2: MixEntry[] = [read(USERS, 0.2), read('GET /users/{id}', 0.3), write('POST /users', 0.1, 'form'), write('PATCH /users/{id}', 0.1), write('DELETE /orders/{id}', 0.1), write('PUT /users/{id}', 0.2, 'form')];

const board = (routes: readonly string[], accepts: ContentType[], tier: AppTier): BoardSpec => ({
  nodes: [
    client('app', [1632, 1080], {}, 'Mobile app'),
    appServer('api', [1920, 1080], tier, { routes: routes.map((endpoint) => ({ endpoint })), accepts }, 'API'),
    sqlDb('users', [2208, 1080], 'XL', { monthlyCost: FREE }, 'Users DB'),
  ],
  links: [wire('app', 'api'), wire('api', 'users')],
});

export const endpoints: LevelSpec = {
  id: '1.3',
  world: 1,
  title: 'Endpoint = Method + Path',
  brief: ['Orange is not red. More servers will not help.', 'Add the rows the clients are asking for.'],
  durationS: 180,
  board: board([USERS], ['json'], 'M'),
  toolbox: { nodes: ['app-server'], actions: ['reconfigure', 'setTier'] },
  wave: { keyframes: [{ t: 0, rps: 400 }], mix: launch },
  chaos: [{ at: 90, type: 'mixShift', mix: v2, durationS: 90, label: 'Mobile app v2', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 250, endpoints: [...ENDPOINTS] },
  brokenFailsOn: ['availability'],
  // Every row the contract names, both body encodings, and a machine with headroom for 400 RPS.
  solution: { board: board(ENDPOINTS, ['json', 'form'], 'L'), actions: [] },
};
