import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  // absolute, so it is the same whether started by `vite build` or by the server's in-process dev middleware
  root: path.join(here, 'web'),
  plugins: [react(), tailwind()],
  resolve: {
    alias: {
      '@core': path.join(here, 'src/core'),
      '@web': path.join(here, 'web/src'),
    },
  },
  build: { outDir: path.join(here, 'dist/web'), emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { fs: { allow: [here] } },
});
