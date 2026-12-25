import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../users/user.schema';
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
      { name: User.name, schema: UserSchema },
    ]),
  ],
  providers: [PushService],
  exports: [PushService],
})
export class PushModule {}
