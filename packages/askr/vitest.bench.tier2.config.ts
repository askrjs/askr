import { defineConfig } from 'vite-plus';
import {
  benchDefine,
  benchOxc,
  benchResolve,
  createBenchTestConfig,
} from './vitest.bench.shared';

export default defineConfig({
  define: benchDefine,
  oxc: benchOxc,
  test: {
    projects: [
      {
        extends: true,
        test: createBenchTestConfig({
          name: 'tier2-node',
          environment: 'node',

          include: ['benches/tier2/tier2-subsystem-ssr-*.{ts,tsx}'],
        }),
      },
      {
        extends: true,
        test: createBenchTestConfig({
          name: 'tier2-jsdom',
          environment: 'jsdom',

          include: ['benches/tier2/tier2-subsystem-*.tsx'],
          exclude: ['benches/tier2/tier2-subsystem-ssr-*.tsx'],
          setupFiles: ['tests/setup-bench-env.ts'],
        }),
      },
    ],
  },
  resolve: benchResolve,
});
