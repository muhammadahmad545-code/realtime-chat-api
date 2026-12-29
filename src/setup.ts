import { INestApplicationContext, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { Server, ServerOptions } from 'socket.io';
import { fewAtOnce } from './common/few-at-once';
import { countProxies } from './common/proxies';
import { APP_CONFIG, AppConfig } from './config';
import { noEndlessRequests } from './slow-requests';

/** Socket.IO with the same allowed websites as the REST API. */
class ChatIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly origins: string[],
  ) {
    super(app);
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    return super.createIOServer(port, {
      ...options,
      cors: { origin: this.origins },
      // Pictures go over HTTP, so a socket message never needs to be big.
      maxHttpBufferSize: 50_000,
      // Someone who connects but never signs in is not kept waiting around.
      connectTimeout: 20_000,
    }) as Server;
  }
}

/** Everything `main.ts` and the tests must set up in the same way. */
export function setupApp(app: NestExpressApplication): AppConfig {
  const config = app.get<AppConfig>(APP_CONFIG);

  app.set('trust proxy', config.trustProxy);
  app.use(countProxies(config.trustProxy));
  app.use(noEndlessRequests);
  app.use(fewAtOnce());
  app.use(helmet());
  app.enableCors({ origin: config.clientOrigins });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useWebSocketAdapter(new ChatIoAdapter(app, config.clientOrigins));
  app.enableShutdownHooks();
  // Enough for the biggest document on a slow phone. `noEndlessRequests` ends stuck ones sooner.
  app.getHttpServer().requestTimeout = 30 * 60_000;

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('Realtime Chat API')
      .setDescription(
        'REST endpoints of the chat. Live events are described in the README.',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .build(),
  );
  SwaggerModule.setup('api', app, document);

  return config;
}
