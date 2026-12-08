import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

/** Blueprint section 4: directory boundaries, enforced by the build rather than by discipline. */
const boundary = (message, ...group) => ['error', { patterns: [{ group, message }] }];

export default defineConfig(
  globalIgnores(['dist/', 'coverage/', 'node_modules/', '.scratch/', 'android/']),
  js.configs.recommended,
  tseslint.configs.strict,
  {
    files: ['**/*.ts'],
    rules: {
      // Comments and blank lines count: 250 means 250.
      'max-lines': ['error', { max: 250, skipBlankLines: false, skipComments: false }],
      'max-lines-per-function': ['warn', { max: 60, skipBlankLines: true, skipComments: true }],
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
  {
    // The engine is pure: no DOM, no wall clock, no unseeded randomness. It must run headless.
    files: ['src/engine/**/*.ts'],
    rules: {
      'no-restricted-imports': boundary(
        'engine/ may import only from engine/ and levels/schema/.',
        '**/canvas/**',
        '**/ui/**',
        '**/app/**',
        '**/levels/catalog/**',
        '**/levels/worlds/**',
        '**/levels/campaign*',
      ),
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'engine/ is headless.' },
        { name: 'document', message: 'engine/ is headless.' },
        { name: 'performance', message: 'engine/ runs on sim ticks, not wall-clock time.' },
        { name: 'requestAnimationFrame', message: 'engine/ is stepped by app/GameLoop.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Use the seeded Rng (engine/core/Rng).' },
        { object: 'Date', property: 'now', message: 'Use the sim tick, not wall-clock time.' },
      ],
    },
  },
  {
    files: ['src/canvas/**/*.ts'],
    rules: {
      'no-restricted-imports': boundary('canvas/ renders engine snapshots; it does not reach into ui/ or app/.', '**/ui/**', '**/app/**'),
    },
  },
  {
    files: ['src/levels/**/*.ts'],
    rules: {
      'no-restricted-imports': boundary('levels/ is data plus a reference solution: no rendering or app logic.', '**/canvas/**', '**/ui/**', '**/app/**'),
    },
  },
  {
    files: ['src/ui/**/*.ts'],
    rules: {
      'no-restricted-imports': boundary('ui/ talks to the engine through the bus, not through app/ wiring.', '**/app/GameLoop*', '**/app/GameSession*'),
    },
  },
  {
    // describe() blocks are long by nature; the 250-line file cap still applies.
    files: ['src/tests/**/*.ts'],
    rules: { 'max-lines-per-function': 'off' },
  },
);
