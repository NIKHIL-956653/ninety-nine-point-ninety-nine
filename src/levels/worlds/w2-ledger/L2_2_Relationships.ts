import type { SchemaSpec, TableSpec } from '../../../engine/data/Schema';
import { appServer, client, sqlDb, wire } from '../../catalog/NodeCatalog';
import type { BoardSpec, LevelSpec } from '../../schema/LevelSpec';
import type { MixEntry } from '../../schema/WaveSpec';

/**
 * 2.2 Relationships. Concept: one-to-many through a foreign key, many-to-many through a junction
 * table; a foreign key column needs an index or every lookup by it is a sweep.
 *
 * Broken board: `posts.user_id` points at users with no index, so a user's posts are a sweep of
 * 50,000 rows. `courses` fakes many-to-many with a `student_ids` array column: both enrollment
 * queries sweep the fat course rows, and nothing stops the same student enrolling twice.
 *
 * Numbers that differ from the blueprint: 400 RPS and a $600 budget, so a Large database and a Large API fit; the boss doubles the
 * many-to-many queries rather than quintupling them, which no database in budget survives.
 */

const USER_POSTS = 'GET /users/{id}/posts';
const COURSE_STUDENTS = 'GET /courses/{id}/students';
const STUDENT_COURSES = 'GET /students/{id}/courses';
const ENROL = 'POST /enrollments';
const DUPLICATES = 'duplicateEnrollments';

const junction: TableSpec[] = [
  { name: 'courses', rows: 2000, columns: [{ name: 'id', pk: true }, { name: 'title' }] },
  {
    name: 'enrollments',
    rows: 60_000,
    columns: [{ name: 'id', pk: true }, { name: 'student_id', ref: 'students', fk: true, indexed: true }, { name: 'course_id', ref: 'courses', fk: true, indexed: true }, { name: 'student_course', unique: true }],
  },
];

const schema = (postsIndexed: boolean): SchemaSpec => ({
  tables: [
    { name: 'users', rows: 10_000, columns: [{ name: 'id', pk: true }, { name: 'name' }] },
    { name: 'posts', rows: 50_000, columns: [{ name: 'id', pk: true }, { name: 'user_id', ref: 'users', indexed: postsIndexed }, { name: 'body' }] },
    { name: 'students', rows: 20_000, columns: [{ name: 'id', pk: true }, { name: 'name' }] },
    // An array of student ids in every course row: 2 KB rows that every enrollment query has to sweep.
    { name: 'courses', rows: 2000, rowBytes: 2000, columns: [{ name: 'id', pk: true }, { name: 'title' }, { name: 'student_ids' }] },
  ],
  fixes: [{ id: 'junction', label: 'Junction table: enrollments', tables: junction }],
});

const board = (postsIndexed: boolean): BoardSpec => ({
  nodes: [
    client('campus', [1632, 1080], { users: 800 }, 'Campus'),
    appServer('api', [1920, 1080], 'L', { routes: [{ endpoint: USER_POSTS }, { endpoint: COURSE_STUDENTS }, { endpoint: STUDENT_COURSES }, { endpoint: ENROL }] }, 'API'),
    sqlDb('db', [2208, 1080], 'L', { schema: schema(postsIndexed) }, 'Campus DB'),
  ],
  links: [wire('campus', 'api'), wire('api', 'db')],
});

const mix = (enrollmentShare: number): MixEntry[] => {
  const rest = (1 - enrollmentShare) / 0.55;
  return [
    { kind: 'read', share: 0.4 * rest, endpoint: USER_POSTS, query: [{ table: 'users', by: 'id' }, { table: 'posts', by: 'user_id' }] },
    { kind: 'read', share: 0.25 * enrollmentShare / 0.45, endpoint: COURSE_STUDENTS, query: [{ table: 'courses' }], queryWith: { junction: [{ table: 'enrollments', by: 'course_id' }, { table: 'students', by: 'id' }] } },
    { kind: 'read', share: 0.2 * enrollmentShare / 0.45, endpoint: STUDENT_COURSES, query: [{ table: 'courses' }], queryWith: { junction: [{ table: 'enrollments', by: 'student_id' }, { table: 'courses', by: 'id' }] } },
    { kind: 'write', share: 0.12 * rest, endpoint: ENROL, query: [{ table: 'courses', by: 'id', update: true }], queryWith: { junction: [{ table: 'enrollments', insert: true }] } },
    // One enrollment in five is a second click on the same button.
    { kind: 'write', share: 0.03 * rest, endpoint: ENROL, query: [{ table: 'courses', by: 'id', update: true, violates: ['unique'], counter: DUPLICATES }], queryWith: { junction: [{ table: 'enrollments', insert: true, violates: ['unique'], counter: DUPLICATES }] } },
  ];
};

export const relationships: LevelSpec = {
  id: '2.2',
  world: 2,
  title: 'Relationships',
  brief: ['Posts point at users. Courses hold a list of students.', 'One sweeps. The other sweeps and double-enrols. Fix the shape.'],
  durationS: 180,
  board: board(false),
  toolbox: { nodes: [], actions: ['reconfigure', 'setTier'], schema: ['keys', 'fixes'] },
  wave: { keyframes: [{ t: 0, rps: 400 }], mix: mix(0.45) },
  // Enrollment day: the many-to-many queries come twice as often.
  chaos: [{ at: 90, type: 'mixShift', mix: mix(0.62), multiplier: 1.45, durationS: 40, label: 'Enrollment day', boss: true }],
  sla: { latency: { percentile: 0.99, maxMs: 150 }, availability: 0.999, budget: 600, integrity: { [DUPLICATES]: 0 } },
  brokenFailsOn: ['latency', 'integrity'],
  // An index on posts.user_id, and the junction table: two foreign keys, both indexed, and a UNIQUE pair that bounces the second click.
  solution: {
    actions: [
      { tick: 0, nodeId: 'db', type: 'reconfigure', patch: { column: { table: 'posts', name: 'user_id', set: { indexed: true } } } },
      { tick: 0, nodeId: 'db', type: 'reconfigure', patch: { fix: 'junction' } },
    ],
  },
};
