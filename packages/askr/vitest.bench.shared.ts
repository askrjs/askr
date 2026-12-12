import {
  createNodeEnvDefine,
  createPackageAliases,
} from './tooling/askr-tooling';

export const benchDefine = createNodeEnvDefine('production');

export const benchOxc = {
  jsx: {
    runtime: 'automatic' as const,
    importSource: '@askrjs/askr',
  },
};

export const benchResolve = {
  alias: createPackageAliases(),
};

export function createBenchTestConfig(options: {
  name: string;
  environment: 'jsdom' | 'node';

  include: readonly string[];
  exclude?: readonly string[];
  setupFiles?: readonly string[];
}) {
  return {
    name: options.name,
    environment: options.environment,
    globals: true,
    include: [...options.include],
    ...(options.exclude ? { exclude: [...options.exclude] } : {}),
    ...(options.setupFiles ? { setupFiles: [...options.setupFiles] } : {}),
    fileParallelism: false,
    maxWorkers: 1,
    pool: 'forks' as const,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    benchmark: {
      include: [...options.include],
      ...(options.exclude ? { exclude: [...options.exclude] } : {}),
      includeSamples: false,
    },
  };
}
