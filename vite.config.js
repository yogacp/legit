import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [svelte()],
  build: { outDir: 'dist', assetsInlineLimit: 0 },
  // Many tests start git servers, sshd or several child processes; on a busy machine they pass the 5 s default
  test: { include: ['tests/**/*.test.js'], environment: 'node', testTimeout: 30_000 },
});
