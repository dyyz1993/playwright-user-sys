import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@shared': path.resolve(__dirname, './src/shared'),
      '@manager': path.resolve(__dirname, './src/manager'),
      '@machine': path.resolve(__dirname, './src/machine'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: [
      'src/tests/unit/**/*.test.ts',
      // 仓库根 tests/unit：不依赖数据库 / 服务 / 浏览器的单测，以前只挂在需要 MySQL 的默认配置里，CI 从没跑过
      'tests/unit/**/*.test.ts',
      // 和机器端源码同目录的单测
      'src/machine/session_handlers/**/*.test.ts',
      // src/tests 下不需要数据库 / 服务 / 浏览器的几份；同目录里要数据库的仍留在默认配置
      'src/tests/plugins/**/*.test.ts',
      'src/tests/utils/**/*.test.ts',
      'src/tests/sdk/validation.test.ts',
      'src/tests/integration/cdp-direct-connect.test.ts',
    ],
    exclude: ['node_modules', 'dist'],
    testTimeout: 60000,
    hookTimeout: 60000,
    globalSetup: ['./src/tests/unit.globalSetup.ts'],
    setupFiles: ['./src/tests/unit.setup.ts'],
    fileParallelism: false,
    maxConcurrency: 1,
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/tests/**', 'src/**/*.d.ts', 'src/types/**', 'src/migrations/**'],
    },
  },
});
