import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { ChatGateway } from './chat.gateway.js';
import { Database } from './database.js';
import { seedDemos, seedTestAccount } from './seed.js';
import { seedActivity } from './seed-activity.js';
import { AppModule } from './app.module.js';
import type { AppConfig } from './config.js';

export async function createApp(config: AppConfig, log = false) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.configure(config), {
    logger: log ? ['error', 'warn', 'log'] : false,
    bodyParser: false,
    abortOnError: false,
  });
  app.setGlobalPrefix('api');
  app.enableCors({ origin: config.origins, credentials: true });
  app.use('/api', (req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !config.origins.includes(req.headers.origin ?? '')) {
      res.status(403).json({ statusCode: 403, message: 'Origin forbidden' });
      return;
    }
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof SyntaxError && 'type' in error && error.type === 'entity.parse.failed') {
      res.status(400).json({ statusCode: 400, message: 'Malformed JSON body' });
      return;
    }
    next(error);
  });
  const db = app.get(Database);
  seedDemos(db);
  if (config.testAccount) await seedTestAccount(db);
  if (config.seedActivity) await seedActivity(db, config.dataDir);
  app.get(ChatGateway).attach(app.getHttpServer(), config.origins);
  await app.init();
  return app;
}

async function main() {
  const port = Number(process.env.PORT ?? 3000);
  const app = await createApp({
    dataDir: process.env.QUIETLY_DATA_DIR ?? fileURLToPath(new URL('../../../.quietly/', import.meta.url)),
    origins: (process.env.QUIETLY_ORIGINS ??
      `http://localhost:${port},http://127.0.0.1:${port},http://localhost:4445,http://127.0.0.1:4445`)
      .split(',').map(origin => origin.trim()).filter(Boolean),
    secureCookies: process.env.QUIETLY_SECURE_COOKIES === 'true',
    testAccount: process.env.QUIETLY_TEST_ACCOUNT === 'true',
    seedActivity: process.env.QUIETLY_SEED_ACTIVITY !== 'false',
  }, true);
  app.enableShutdownHooks();
  await app.listen(port, '127.0.0.1');
}

if (import.meta.main) {
  await main();
}
