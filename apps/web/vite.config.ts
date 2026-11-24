import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const apiPort = process.env.PORT ?? 3000;
const proxy = {
  '/api': 'http://127.0.0.1:' + apiPort,
  '/socket.io': { target: 'ws://127.0.0.1:' + apiPort, ws: true },
};

export default defineConfig({
  plugins: [react(), tailwind()],
  server: {
    host: '127.0.0.1',
    port: Number(process.env.QUIETLY_WEB_PORT ?? 5173),
    strictPort: true,
    proxy,
  },
  preview: {
    host: '127.0.0.1',
    port: Number(process.env.QUIETLY_WEB_PORT ?? 5173),
    strictPort: true,
    proxy,
  },
  test: { environment: 'jsdom' },
});
