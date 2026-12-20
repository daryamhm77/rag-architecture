import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The dashboard is built into public/, which every NestJS process serves. */
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../public', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  worker: { format: 'es' },
  server: { port: 5173, fs: { allow: ['..'] } },
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
});
