import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app/app.module';
import { configureApp, GLOBAL_PREFIX, resolveListenHost } from './app/configure-app';

async function bootstrap() {
  // Body parsers are registered by configureApp (JSON / urlencoded limit raised to 25 MB).
  // CORS origins come from CORS_ORIGINS (defaults: the desktop app's dev server and Tauri webview).
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  configureApp(app);
  const port = process.env.PORT || 3000;
  // No authentication: listen on loopback unless HOST says otherwise (e.g. HOST=0.0.0.0).
  const host = resolveListenHost(process.env.HOST);
  await app.listen(port, host);
  const urlHost = host.includes(':') ? `[${host}]` : host;
  Logger.log(`🚀 Application is running on: http://${urlHost}:${port}/${GLOBAL_PREFIX}`);
}

void bootstrap();
