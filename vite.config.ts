import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rolldownOptions: {
      // 2026wrapped.html is the same app shell with its own link-preview tags.
      input: {
        main: path.resolve(__dirname, 'index.html'),
        wrapped: path.resolve(__dirname, '2026wrapped.html'),
      },
    },
  },
  server: {
    port: 5173,
  },
});

