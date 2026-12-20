import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/component/**/*.test.ts', 'tests/contract/**/*.test.ts'],
    testTimeout: 30000
  }
});
