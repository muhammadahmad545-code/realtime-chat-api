import { INestApplicationContext, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import type { IncomingMessage } from 'http';
import { Server, ServerOptions } from 'socket.io';
import { addressOf, networkOf } from './common/address';
import { fewAtOnce } from './common/few-at-once';
import { countProxies } from './common/proxies';
import { RateLimiter } from './common/rate-limiter';
import { APP_CONFIG, AppConfig } from './config';
import { noEndlessRequests } from './slow-requests';

/** Per minute. All people of a school or an office may come back at the same time. */
const CONNECTIONS_PER_NETWORK = 600;

/** Socket.IO with the same allowed websites as the REST API. */
class ChatIoAdapter extends IoAdapter {
  private readonly limit = new RateLimiter(CONNECTIONS_PER_NETWORK, 60_000);

  constructor(
    app: INestApplicationContext,
    private readonly config: AppConfig,
  ) {
    super(app);
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    return super.createIOServer(port, {
      ...options,
      cors: { origin: this.config.clientOrigins },
      // Pictures go over HTTP, so a socket message never needs to be big.
      maxHttpBufferSize: 50_000,
      // Someone who connects but never signs in is not kept waiting around.
      connectTimeout: 20_000,
      // Each takes some memory, also before anybody signs in.
      allowRequest: (
        request: IncomingMessage,
        answer: (problem: string | null, allowed: boolean) => void,
      ) => {
        const ip = addressOf(request, this.config.trustProxy);
        const allowed = this.limit.allow(networkOf({ ip }));
        answer(allowed ? null : 'too many connections', allowed);
      },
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
  app.useWebSocketAdapter(new ChatIoAdapter(app, config));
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
