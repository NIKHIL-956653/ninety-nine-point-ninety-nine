import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The engine is pure, so its tests run headless in plain Node.
    environment: 'node',
    include: ['src/tests/**/*.test.ts'],
  },
});
