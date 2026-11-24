import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { ChatGateway } from './chat.gateway.js';
import { Database } from './database.js';
import { seedDemos } from './seed.js';
import { AppModule } from './app.module.js';
import type { AppConfig } from './config.js';
import { requestToken } from './auth.js';

export async function createApp(config: AppConfig, log = false) {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.configure(config), {
    logger: log ? ['error', 'warn', 'log'] : false,
    bodyParser: false,
    abortOnError: false,
  });
  app.setGlobalPrefix('api');
  const nativeOrigins = config.nativeOrigins ?? [];
  app.enableCors((req: express.Request, callback) => {
    const origin = req.headers.origin ?? '';
    callback(null, nativeOrigins.includes(origin)
      ? { origin: nativeOrigins }
      : { origin: config.origins, credentials: true });
  });
  app.use('/api', (req: express.Request, res: express.Response, next: express.NextFunction) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    const authorization = req.headers.authorization !== undefined;
    const negotiation = req.headers['x-quietly-session'];
    const origin = req.headers.origin ?? '';
    const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    const signingIn = req.method === 'POST' && /^\/auth\/(login|register)\/?$/i.test(req.path);
    if (authorization) {
      try {
        if (req.headersDistinct.authorization?.length !== 1) throw new Error();
        requestToken(req.headers);
      } catch {
        res.status(401).json({ statusCode: 401, message: 'Sign in required' });
        return;
      }
    }
    const nativeOrigin = nativeOrigins.includes(origin);
    const native = authorization || negotiation !== undefined;
    const allowed = native ? nativeOrigin : !nativeOrigin && (!mutation || config.origins.includes(origin));
    if (!allowed || (negotiation !== undefined && (negotiation !== 'bearer' || !signingIn)) ||
        (authorization && signingIn && negotiation === undefined)) {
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
  seedDemos(app.get(Database));
  app.get(ChatGateway).attach(app.getHttpServer(), config.origins, nativeOrigins);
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
    nativeOrigins: (process.env.QUIETLY_NATIVE_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean),
  }, true);
  app.enableShutdownHooks();
  await app.listen(port, '127.0.0.1');
}

if (import.meta.main) {
  await main();
}
