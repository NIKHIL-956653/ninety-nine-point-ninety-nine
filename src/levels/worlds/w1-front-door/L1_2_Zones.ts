import type { AppTier } from '../../../engine/nodes/AppServerNode';
import { appServer, authoritative, client, dnsServer, resolver, sqlDb, wire } from '../../catalog/NodeCatalog';
import { FREE } from '../../catalog/Prices';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';

/**
 * 1.2 Zones and Subdomains. Concept: a zone holds the records for a domain and its subdomains;
 * different names can resolve to different servers; the root is replicated thirteen times.
 *
 * Broken board: the zone has one record, so app., docs. and courses.alienbank.com all land on
 * one Medium server that saturates in the first half minute while two others sit idle. Nothing
 * caches either, so the chain is walked for every request.
 */

export const HOSTS = { app: 'app.alienbank.com', docs: 'docs.alienbank.com', courses: 'courses.alienbank.com' } as const;

export const zonesBoard = (zone: Record<string, string>, cache: boolean, appTier: AppTier): BoardSpec => ({
  nodes: [
    client('customers', [1344, 1080], { users: 3000 }, 'Customers'),
    resolver('resolver', [1632, 744], { cache }),
    dnsServer('root', [1920, 600], 'dns-root'),
    dnsServer('tld', [1920, 744], 'dns-tld'),
    authoritative('zone', [1920, 888], zone, 300),
    appServer('app', [1920, 1080], appTier, {}, 'app.'),
    appServer('docs', [1920, 1224], 'M', {}, 'docs.'),
    appServer('courses', [1920, 1368], 'M', {}, 'courses.'),
    sqlDb('ledger', [2208, 1224], 'XL', { monthlyCost: FREE }, 'Ledger'),
  ],
  links: [
    wire('customers', 'resolver', { latencyMs: 10 }),
    wire('resolver', 'root', { latencyMs: 40 }),
    wire('resolver', 'tld', { latencyMs: 30 }),
    wire('resolver', 'zone', { latencyMs: 30 }),
    wire('customers', 'app'),
    wire('customers', 'docs'),
    wire('customers', 'courses'),
    wire('app', 'ledger'),
    wire('docs', 'ledger'),
    wire('courses', 'ledger'),
  ],
});

export const zones: LevelSpec = {
  id: '1.2',
  world: 1,
  title: 'Zones and Subdomains',
  brief: ['Three names, one record, one server on fire.', 'The zone file is the traffic map. Draw it.'],
  durationS: 180,
  board: zonesBoard({ '*': 'app' }, false, 'M'),
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'] },
  wave: {
    keyframes: [{ t: 0, rps: 900 }],
    mix: [
      { kind: 'read', share: 0.5, host: HOSTS.app },
      { kind: 'read', share: 0.3, host: HOSTS.docs },
      { kind: 'read', share: 0.2, host: HOSTS.courses },
    ],
  },
  // The .com servers have a bad day: 600 ms on every question they get. Only names the resolver already knows stay fast.
  chaos: [{ at: 90, type: 'latencyInject', links: [{ from: 'resolver', to: 'tld' }], addMs: 600, durationS: 40, label: 'TLD slowdown', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.995, budget: 350 },
  brokenFailsOn: ['latency', 'availability'],
  // One record per name, the resolver caching them, and a Large machine for the half of the traffic that is app.
  solution: { board: zonesBoard({ [HOSTS.app]: 'app', [HOSTS.docs]: 'docs', [HOSTS.courses]: 'courses' }, true, 'L'), actions: [] },
};
