import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });
  const config = app.get(ConfigService);

  // Increase body payload limit to 50mb for bulk uploads
  // Razorpay signs the exact bytes it sends, so its webhook keeps them (req.rawBody). Nest's own rawBody option does
  // not help here: this parser runs first. Only that route, so no other webhook's behaviour changes.
  app.use(
    json({
      limit: '50mb',
      verify: (req: any, _res, buf) => {
        if (typeof req.originalUrl === 'string' && req.originalUrl.split('?')[0] === '/api/webhooks/razorpay') req.rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: '50mb' }));

  // Frontend's apiFetch (apps/web/src/lib/api.ts) and the Vite dev proxy both
  // assume every route lives under /api — keep this in sync with those.
  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true }),
  );
  app.enableCors();

  // Lets a `pm2 restart` / SIGTERM run onModuleDestroy, so an in-flight broadcast batch can finish
  // instead of being cut off mid-send.
  app.enableShutdownHooks();

  const port = config.get<number>('PORT') ?? 3000;
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`API listening on http://localhost:${port}`);
}

bootstrap();
