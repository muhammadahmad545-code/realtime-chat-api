import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  PushKeys,
  PushKeysSchema,
  Subscription,
  SubscriptionSchema,
} from './push.schemas';
import { PushService } from './push.service';
import { UsersModule } from '../users/users.module';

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
