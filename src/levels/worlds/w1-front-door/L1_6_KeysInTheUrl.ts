import { appServer, attacker, authGate, client, loadBalancer, sink, sqlDb, tap, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';

/**
 * 1.6 Keys in the URL. Concept: path and query parameters end up in browser history, proxy logs
 * and server logs; credentials belong in the body; and only encryption hides a body from a wire.
 *
 * Broken board: the shop logs in with GET /login?username=...&password=.... Three logs copy every
 * URL, the Leaked Credentials counter climbs, and purple takeover particles start walking in
 * through the front door with the stolen pairs.
 */

const LOGIN = 'POST /login';

export const keysBoard = (credentialsIn: 'url' | 'body', tls: boolean): BoardSpec => ({
  nodes: [
    client('shoppers', [1344, 1080], { users: 3000, frontDoor: { credentialsIn } }, 'Shoppers'),
    attacker('attacker', [1344, 1368], { counter: 'takeovers', rps: 30, mix: { kind: 'bot', share: 1, endpoint: LOGIN, auth: 'user' } }),
    authGate('gate', [1632, 1080], {}, 'Auth Gate'),
    loadBalancer('lb', [1920, 1080], { health: { enabled: true } }),
    appServer('shop1', [2208, 960], 'M', {}, 'Shop 1'),
    appServer('shop2', [2208, 1200], 'M', {}, 'Shop 2'),
    sqlDb('accounts', [2496, 1080], 'XL', { monthlyCost: FREE }, 'Accounts'),
    sink('history', [1344, 792], 'history', { feeds: 'attacker' }, 'Browser History'),
    sink('sniffer', [1632, 792], 'sniffer', { feeds: 'attacker' }, 'Café Wi-Fi'),
    sink('proxyLog', [1920, 792], 'proxy-log', { feeds: 'attacker' }, 'Proxy Log'),
    sink('serverLog', [2208, 720], 'server-log', { feeds: 'attacker' }, 'Server Log'),
  ],
  links: [
    wire('shoppers', 'gate', { tls }),
    wire('attacker', 'gate'),
    wire('gate', 'lb', { tls }),
    wire('lb', 'shop1', { tls }),
    wire('lb', 'shop2', { tls }),
    wire('shop1', 'accounts', { tls }),
    wire('shop2', 'accounts', { tls }),
    tap('shoppers', 'history'),
    tap('gate', 'sniffer'),
    tap('lb', 'proxyLog'),
    tap('shop1', 'serverLog'),
    tap('shop2', 'serverLog'),
  ],
});

export const keysInTheUrl: LevelSpec = {
  id: '1.6',
  world: 1,
  title: 'Keys in the URL',
  brief: ['The password is in the address bar. Three logs are reading it.', 'Hide it in the body. Then hide the body.'],
  durationS: 180,
  board: keysBoard('url', false),
  toolbox: { nodes: ['auth-gate'], actions: ['reconfigure'] },
  wave: {
    keyframes: [{ t: 0, rps: 200 }],
    mix: [
      { kind: 'read', share: 0.8, endpoint: 'GET /account' },
      { kind: 'write', share: 0.2, endpoint: LOGIN, credentials: true },
    ],
  },
  // A sniffer on the café Wi-Fi copies every plaintext particle on the shoppers' wire for 40 s. Bodies included.
  chaos: [{ at: 90, type: 'snifferTap', target: 'sniffer', durationS: 40, label: 'Sniffer on the café Wi-Fi', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 300, integrity: { leakedCredentials: 0, takeovers: 0 } },
  brokenFailsOn: ['integrity'],
  // Credentials in the body keep them out of every log; TLS on the wires keeps them from the sniffer.
  solution: { board: keysBoard('body', true), actions: [] },
};
