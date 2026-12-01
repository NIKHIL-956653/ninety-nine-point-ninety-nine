import type { SchemaSpec } from '../../../engine/data/Schema';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 2.6 Thin Rows, Fat Rows. Concept: a one-to-one split keeps the light, searchable fields in a
 * thin table and the heavy content in a fat one behind it, so searches sweep or hop over thin rows
 * and only the requests that open content pay the extra hop.
 *
 * Broken board: one `contents` table holds title, type and the media itself in the same 2 KB
 * row. Every search sweeps those rows, and the boss uploads a thousand more.
 *
 * Numbers that differ from the blueprint: 100 rows of 2 KB, not 2 MB, so the broken board burns
 * slowly rather than stalling outright; a 2 MB sweep would be seconds per search.
 */

const SEARCH = 'GET /search';
const OPEN = 'GET /contents/{id}';
const UPLOAD = 'POST /contents';
const FAT_ROW_BYTES = 2000;

const schema = (): SchemaSpec => ({
  tables: [{ name: 'contents', rows: 100, rowBytes: FAT_ROW_BYTES, columns: [{ name: 'id', pk: true }, { name: 'title' }, { name: 'type' }, { name: 'media' }] }],
  fixes: [
    {
      id: 'split',
      label: 'Split: contents / media',
      tables: [
        { name: 'contents', rows: 100, columns: [{ name: 'id', pk: true }, { name: 'title', indexed: true }, { name: 'type' }] },
        { name: 'media', rows: 100, rowBytes: FAT_ROW_BYTES, columns: [{ name: 'content_id', pk: true, ref: 'contents' }, { name: 'blob' }] },
      ],
    },
  ],
});

const board: BoardSpec = {
  nodes: [
    client('viewers', [1632, 1080], { users: 1000 }, 'Viewers'),
    appServer('api', [1920, 1080], 'M', { routes: [{ endpoint: SEARCH }, { endpoint: OPEN }, { endpoint: UPLOAD }] }, 'API'),
    sqlDb('db', [2208, 1080], 'M', { schema: schema() }, 'Media DB'),
  ],
  links: [wire('viewers', 'api'), wire('api', 'db')],
};

const mix: MixEntry[] = [
  { kind: 'read', share: 0.7, endpoint: SEARCH, query: [{ table: 'contents', by: 'title' }], queryWith: { split: [{ table: 'contents', by: 'title' }] } },
  { kind: 'read', share: 0.25, endpoint: OPEN, query: [{ table: 'contents', by: 'id' }], queryWith: { split: [{ table: 'contents', by: 'id' }, { table: 'media', by: 'content_id' }] } },
  { kind: 'write', share: 0.05, endpoint: UPLOAD, query: [{ table: 'contents', insert: true }], queryWith: { split: [{ table: 'contents', insert: true }, { table: 'media', insert: true }] } },
];

export const thinRowsFatRows: LevelSpec = {
  id: '2.6',
  world: 2,
  title: 'Thin Rows, Fat Rows',
  brief: ['Every row carries the whole video. Every search reads every row.', 'Split the table. Let the beam fly over thin rows.'],
  durationS: 180,
  board,
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'], schema: ['keys', 'fixes'] },
  wave: { keyframes: [{ t: 0, rps: 350 }], mix },
  // Upload day: a thousand new videos in thirty seconds. Fat rows make every search four times longer; thin rows barely notice.
  chaos: [{ at: 90, type: 'tableGrowth', target: 'db', table: 'contents', rows: 1000, durationS: 30, label: 'Upload day', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 450 },
  brokenFailsOn: ['latency', 'availability'],
  // The 1:1 split, with an index on the title the searches use.
  solution: { actions: [{ tick: 0, nodeId: 'db', type: 'reconfigure', patch: { fix: 'split' } }] },
};
