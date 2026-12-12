import { defineConfig } from 'vite-plus';
import { benchFiles } from '../../tooling/bench';
import { componentConfig } from '../../tooling/components.config';

export default defineConfig({
  ...componentConfig,
  test: { ...componentConfig.test, ...benchFiles, environment: 'jsdom' },
});
