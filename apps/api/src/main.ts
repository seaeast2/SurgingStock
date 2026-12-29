import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import type { Request, Response, NextFunction } from 'express';

async function bootstrap() {
  const envFile = resolve(import.meta.dirname, '../.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Long-lived ranking streams must not block server restarts.
    forceCloseConnections: true,
  });
  app.enableShutdownHooks();
  app.setGlobalPrefix('api');
  const webRoot = resolve(import.meta.dirname, '../../web/dist');
  app.useStaticAssets(webRoot);
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' && /^\/broadcast\/?$/.test(req.path)) {
      res.sendFile(resolve(webRoot, 'index.html'));
    } else next();
  });
  await app.listen(Number(process.env.PORT ?? 3000));
}

void bootstrap();
