import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AccountController } from '../account/account.controller';
import { AuthModule } from '../auth/auth.module';
import { ImagesModule } from '../images/images.module';
import {
  Notification,
  NotificationSchema,
} from '../notifications/notification.schema';
import { NotificationsController } from '../notifications/notifications.controller';
import { NotificationsService } from '../notifications/notifications.service';
import { MembersService } from '../rooms/members.service';
import { RoomsController } from '../rooms/rooms.controller';
import {
  Ban,
  BanSchema,
  Member,
  MemberSchema,
  Report,
  ReportSchema,
  Room,
  RoomSchema,
} from '../rooms/rooms.schemas';
import { RoomsService } from '../rooms/rooms.service';
import { UsersModule } from '../users/users.module';
import { ChatController } from './chat.controller';
import { ChatGateway } from './chat.gateway';
import { Message, MessageSchema } from './chat.schemas';
import { ChatService } from './chat.service';
import { MessageViews } from './message-views';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Message.name, schema: MessageSchema },
      { name: Room.name, schema: RoomSchema },
      { name: Member.name, schema: MemberSchema },
      { name: Ban.name, schema: BanSchema },
      { name: Report.name, schema: ReportSchema },
      { name: Notification.name, schema: NotificationSchema },
    ]),
    AuthModule,
    ImagesModule,
    UsersModule,
  ],
  controllers: [
    RoomsController,
    ChatController,
    NotificationsController,
    AccountController,
  ],
  providers: [
    MessageViews,
    MembersService,
    RoomsService,
    ChatService,
    NotificationsService,
    ChatGateway,
  ],
})
export class ChatModule {}
