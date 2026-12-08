import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'scripts/__tests__/**/*.test.ts'],
    css: false,
    coverage: {
      provider: 'v8',
      include: ['src/lib/**', 'src/components/shared/**', 'src/features/**'],
      thresholds: {
        'src/lib/**': { lines: 80, functions: 80, branches: 70 },
        'src/components/shared/**': { lines: 80, functions: 75 },
        'src/features/**': { lines: 60, functions: 60 },
      },
    },
  },
});
