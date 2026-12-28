import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersModule } from '../users/users.module';
import {
  PushKeys,
  PushKeysSchema,
  Subscription,
  SubscriptionSchema,
} from './push.schemas';
import { PushService } from './push.service';

@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Subscription.name, schema: SubscriptionSchema },
      { name: PushKeys.name, schema: PushKeysSchema },
    ]),
    UsersModule,
  ],
  providers: [PushService],
  exports: [PushService],
})
export class PushModule {}
