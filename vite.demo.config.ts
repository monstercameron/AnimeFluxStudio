// Builds the static demo (see scripts/build-demo.ts and src/core/demo.ts) into docs/, the folder
// GitHub Pages serves. Use `npm run demo:build`; this file is not for the studio itself.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Relative, so the site works from any folder: https://name.github.io/repo/ or a domain of its own
  base: './',
  define: { 'import.meta.env.VITE_DEMO': JSON.stringify('1') },
  // Its own cache, so a demo build never disturbs a studio that is running
  cacheDir: 'node_modules/.vite-demo',
  build: {
    outDir: 'docs',
    // docs/ also holds the written guides: only docs/demo/app and the two HTML files are replaced
    emptyOutDir: false,
    assetsDir: 'demo/app',
    chunkSizeWarningLimit: 4000,
  },
  preview: { port: 4173, strictPort: false },
});
