import { defineConfig } from 'vitest/config';

// Against a real database and Redis: run it with scripts/test-mod.sh, which runs the files side by side.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 40_000, hookTimeout: 40_000, fileParallelism: false, silent: true } });
