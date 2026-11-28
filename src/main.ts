/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */

import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { getCorsOriginConfig } from './config/cors.config';
import { SocketIoAdapter } from './socket-io.adapter';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  const expressApp = app.getHttpAdapter().getInstance() as {
    set: (key: string, value: unknown) => void;
    use: (
      fn: (req: { url: string }, res: unknown, next: () => void) => void,
    ) => void;
  };

  expressApp.set('trust proxy', 1);

  // API responses are per-user and change constantly: never let a browser or
  // proxy keep a copy. With ETags, a body cut off mid-deploy got cached and
  // then "revalidated" (304) forever. Routes that want caching (fonts,
  // sounds) still set their own Cache-Control, which overrides this.
  expressApp.set('etag', false);
  expressApp.use((_req, res, next) => {
    (res as unknown as { setHeader: (k: string, v: string) => void }).setHeader(
      'Cache-Control',
      'no-store',
    );
    next();
  });

  // Normalize /socket.io/?… → /socket.io?… for clients that still send a trailing slash.
  expressApp.use((req, _res, next) => {
    if (req.url.startsWith('/socket.io/?')) {
      req.url = req.url.replace('/socket.io/?', '/socket.io?');
    }
    next();
  });

  app.enableCors({
    origin: getCorsOriginConfig(),
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    credentials: true,
  });

  app.use(cookieParser());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useWebSocketAdapter(new SocketIoAdapter(app));

  const port = Number(process.env.PORT) || 8000;
  await app.listen(port, '0.0.0.0');
  console.log(`Server running on port ${port}`);
}

process.on('unhandledRejection', (reason) => {
  console.error('FULL TRACE:', reason);
});

bootstrap();
