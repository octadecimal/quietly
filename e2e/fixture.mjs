import { test as base, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { createApp } from '../apps/api/dist/main.js';

const root = fileURLToPath(new URL('../apps/web/', import.meta.url));

export const test = base.extend({
  testAccount: [false, { option: true, scope: 'worker' }],
  origin: [async ({ testAccount }, use) => {
    const dataDir = await mkdtemp(join(tmpdir(), 'quietly-browser-'));
    const origins = [];
    let api;
    let web;
    try {
      api = await createApp({ dataDir, origins, secureCookies: false, testAccount });
      await api.listen(0, '127.0.0.1');
      const target = await api.getUrl();
      web = await preview({
        root, preview: {
          host: '127.0.0.1', port: 0, strictPort: true,
          proxy: {
            '/api': target,
            '/socket.io': { target: target.replace('http:', 'ws:'), ws: true },
          },
        },
      });
      const { port } = web.httpServer.address();
      const origin = 'http://127.0.0.1:' + port;
      origins.push(origin);
      await use(origin);
    } finally {
      try {
        await web?.close();
      } finally {
        try {
          await api?.close();
        } finally {
          await rm(dataDir, { recursive: true, force: true });
        }
      }
    }
  }, { scope: 'worker' }],
});

export { expect };
