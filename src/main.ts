import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'fs';
import { AppModule } from './app.module';
import { setupApp } from './setup';

async function bootstrap() {
  if (existsSync('.env')) process.loadEnvFile('.env');

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = setupApp(app);
  await app.listen(config.port);

  const logger = new Logger('Bootstrap');
  logger.log(`Listening on ${await app.getUrl()} (API docs at /api)`);
  if (process.env.NODE_ENV === 'production' && !config.trustProxy) {
    logger.warn(
      'TRUST_PROXY is 0. Behind a proxy, as on most hosts, all visitors then share one limit for signing in.',
    );
  }
}

bootstrap().catch((error: Error) => {
  new Logger('Bootstrap').error(error.message);
  process.exit(1);
});
