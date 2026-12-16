import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { animeFluxSqlitePlugin } from './server/sqlitePlugin';

export default defineConfig({
  plugins: [react(), animeFluxSqlitePlugin()],
  server: {
    port: 5173,
    strictPort: false,
    watch: {
      ignored: ['**/local-h3/**', '**/local-stable-audio/**', '**/exports/**', '**/backups/**', '**/logs/**', '**/.cache/**', '**/*.sqlite*'],
    },
  },
});
