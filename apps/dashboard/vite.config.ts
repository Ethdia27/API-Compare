import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: { conditions: ['@apicompare/source', 'module', 'browser', 'development|production'] },
  server: { proxy: { '/api': process.env.APICOMPARE_SERVER ?? 'http://localhost:3000' } },
});
