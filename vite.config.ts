import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { animeBonesSqlitePlugin } from './server/sqlitePlugin';

export default defineConfig({
  plugins: [react(), animeBonesSqlitePlugin()],
  server: {
    port: 5173,
    strictPort: false,
    watch: {
      ignored: ['**/local-h3/**', '**/local-stable-audio/**', '**/exports/**', '**/.cache/**'],
    },
  },
});
