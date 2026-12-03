import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'url';

// Vitest does not read tsconfig "paths" on its own; mirror the "@/*" ->
// "./src/*" alias from tsconfig.json so tests can import modules that use
// the '@/' specifier (e.g. src/app/api/mutations/_lib/aggregate.ts).
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
});
