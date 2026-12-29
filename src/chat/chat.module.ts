import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AccountController } from '../account/account.controller';
import { AccountService } from '../account/account.service';
import { AuthModule } from '../auth/auth.module';
import { BillsController } from '../bills/bills.controller';
import { BillsService } from '../bills/bills.service';
import { CallsService } from '../calls/calls.service';
import { LimitsModule } from '../common/limits.module';
import { Block, BlockSchema } from '../direct/block.schema';
import { DirectController } from '../direct/direct.controller';
import { DirectService } from '../direct/direct.service';
import { EventNews } from '../events/event-news';
import { EventsController } from '../events/events.controller';
import { EventsService } from '../events/events.service';
import { GamesController } from '../games/games.controller';
import { GamesService } from '../games/games.service';
import { ImagesModule } from '../images/images.module';
import { ClockService } from '../later/clock.service';
import { LaterController } from '../later/later.controller';
import { Later, LaterSchema } from '../later/later.schema';
import { LaterService } from '../later/later.service';
import { ListsController } from '../lists/lists.controller';
import { ListsService } from '../lists/lists.service';
import {
  Notification,
  NotificationSchema,
} from '../notifications/notification.schema';
import { NotificationsController } from '../notifications/notifications.controller';
import { NotificationsService } from '../notifications/notifications.service';
import { OwnerController, SiteController } from '../owner/owner.controller';
import { OwnerService } from '../owner/owner.service';
import { SiteReport, SiteReportSchema } from '../owner/site-report.schema';
import { SiteReportsService } from '../owner/site-reports.service';
import { PushController } from '../push/push.controller';
import { Reminder, ReminderSchema } from '../reminders/reminder.schema';
import { RemindersController } from '../reminders/reminders.controller';
import { RemindersService } from '../reminders/reminders.service';
import { MembersService } from '../rooms/members.service';
import { MyChatsService } from '../rooms/my-chats.service';
import { ReportsService } from '../rooms/reports.service';
import { RoomsController } from '../rooms/rooms.controller';
import {
  Ban,
  BanSchema,
  Member,
  MemberSchema,
  Mute,
  MuteSchema,
  Report,
  ReportSchema,
  Room,
  RoomSchema,
} from '../rooms/rooms.schemas';
import { RoomsService } from '../rooms/rooms.service';
import { SavedController } from '../saved/saved.controller';
import { Saved, SavedSchema } from '../saved/saved.schema';
import { SavedService } from '../saved/saved.service';
import { Status, StatusSchema } from '../statuses/status.schema';
import { StatusesController } from '../statuses/statuses.controller';
import { StatusesService } from '../statuses/statuses.service';
import { Sticker, StickerSchema } from '../stickers/sticker.schema';
import { StickersController } from '../stickers/stickers.controller';
import { StickersService } from '../stickers/stickers.service';
import { UsersModule } from '../users/users.module';
import { ChatController } from './chat.controller';
import { ChatGateway } from './chat.gateway';
import { Message, MessageSchema } from './chat.schemas';
import { ChatService } from './chat.service';
import { MessageNews } from './message-news';
import { MessageStore } from './message-store';
import { MessageViews } from './message-views';
import { ReadingService } from './reading.service';
import { RemovalService } from './removal.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Message.name, schema: MessageSchema },
      { name: Room.name, schema: RoomSchema },
      { name: Member.name, schema: MemberSchema },
      { name: Ban.name, schema: BanSchema },
      { name: Mute.name, schema: MuteSchema },
      { name: Block.name, schema: BlockSchema },
      { name: Report.name, schema: ReportSchema },
      { name: Notification.name, schema: NotificationSchema },
      { name: Saved.name, schema: SavedSchema },
      { name: Later.name, schema: LaterSchema },
      { name: Reminder.name, schema: ReminderSchema },
      { name: Sticker.name, schema: StickerSchema },
      { name: Status.name, schema: StatusSchema },
      { name: SiteReport.name, schema: SiteReportSchema },
    ]),
    AuthModule,
    ImagesModule,
    LimitsModule,
    UsersModule,
  ],
  controllers: [
    RoomsController,
    ChatController,
    NotificationsController,
    AccountController,
    DirectController,
    SavedController,
    LaterController,
    RemindersController,
    EventsController,
    PushController,
    StickersController,
    ListsController,
    GamesController,
    BillsController,
    StatusesController,
    SiteController,
    OwnerController,
  ],
  providers: [
    MessageViews,
    MessageStore,
    MessageNews,
    ReadingService,
    RemovalService,
    ReportsService,
    DirectService,
    MembersService,
    MyChatsService,
    RoomsService,
    ChatService,
    NotificationsService,
    SavedService,
    StickersService,
    LaterService,
    RemindersService,
    EventNews,
    EventsService,
    ListsService,
    GamesService,
    BillsService,
    StatusesService,
    CallsService,
    AccountService,
    SiteReportsService,
    OwnerService,
    ClockService,
    ChatGateway,
  ],
})
export class ChatModule {}
