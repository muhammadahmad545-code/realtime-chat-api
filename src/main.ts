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

  new Logger('Bootstrap').log(
    `Listening on ${await app.getUrl()} (API docs at /api)`,
  );
}

bootstrap().catch((error: Error) => {
  new Logger('Bootstrap').error(error.message);
  process.exit(1);
});
