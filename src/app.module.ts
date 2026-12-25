import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ThrottlerModule } from '@nestjs/throttler';
import os from 'os';
import { AppController } from './app.controller';
import { AuthModule } from './auth/auth.module';
import { ChatModule } from './chat/chat.module';
import { APP_CONFIG, AppConfig } from './config';
import { ConfigModule } from './config.module';
import { ImagesModule } from './images/images.module';
import { LiveModule } from './live/live.module';
import { PushModule } from './push/push.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule,
    MongooseModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        uri: config.mongoUri,
        serverSelectionTimeoutMS: 10_000,
        retryAttempts: 3,
        // The driver loads this by itself, except inside Jest, which blocks it.
        runtimeAdapters: { os },
      }),
    }),
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => [
        { ttl: 60_000, limit: config.requestsPerMinute },
      ],
    }),
    LiveModule,
    PushModule,
    ImagesModule,
    UsersModule,
    AuthModule,
    ChatModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
