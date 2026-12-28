import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { LimitsModule } from '../common/limits.module';
import { APP_CONFIG, AppConfig } from '../config';
import { ImagesModule } from '../images/images.module';
import { UsersModule } from '../users/users.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SignIn, SignInSchema } from './session.schema';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: SignIn.name, schema: SignInSchema }]),
    UsersModule,
    ImagesModule,
    LimitsModule,
    JwtModule.registerAsync({
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({
        secret: config.jwtSecret,
        signOptions: { expiresIn: config.sessionSeconds, algorithm: 'HS256' },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
