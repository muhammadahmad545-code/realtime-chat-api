import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Message, shortText } from '../chat/chat.schemas';
import { MessageViews } from '../chat/message-views';
import { inFuture } from '../common/time';
import { DirectService } from '../direct/direct.service';
import type { WhichMessages } from '../common/mongo';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { Member, stillHas } from '../rooms/rooms.schemas';
import { Reminder } from './reminder.schema';

const MAX_REMINDERS = 50;
const AT_ONCE = 100;

/** "Remind me about this message tomorrow." Nobody else can see them. */
@Injectable()
export class RemindersService implements OnModuleInit {
  constructor(
    @InjectModel(Reminder.name) private readonly reminders: Model<Reminder>,
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly views: MessageViews,
    private readonly direct: DirectService,
    private readonly notifications: NotificationsService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.reminders.init();
  }

  /** Soonest first, and only from chats the person is still in. */
  async list(username: string) {
    const [found, memberships] = await Promise.all([
      this.reminders.find({ username }).sort({ at: 1 }),
      this.memberships.find({ username }),
    ]);
    const mine = new Set(memberships.map((member) => member.room));
    const open = found.filter(({ room }) => mine.has(room));
    const [messages, chat] = await Promise.all([
      this.messages.find({ _id: { $in: open.map((r) => r.messageId) } }),
      this.direct.chatsCalled(
        open.map((r) => r.room),
        username,
      ),
    ]);
    const views = await this.views.present(messages);
    const byId = new Map(views.map((view) => [view._id, view]));
    return open.flatMap(({ messageId, room, at }) => {
      const message = byId.get(messageId.toString());
      if (!message || message.deleted) return [];
      return { at: at.toISOString(), message, room: chat(room) };
    });
  }

  /** A second reminder for the same message replaces the first. */
  async set(username: string, id: string, time: string) {
    const at = inFuture(time);
    const messageId = new Types.ObjectId(id);
    const message = await this.readable(username, messageId);
    if (!message) {
      throw new NotFoundException('This message does not exist any more');
    }
    if (message.expiresAt && message.expiresAt <= at) {
      throw new BadRequestException(
        'This message will be deleted before that time. Choose an earlier time',
      );
    }
    const others = await this.reminders.countDocuments({
      username,
      messageId: { $ne: messageId },
    });
    if (others >= MAX_REMINDERS) {
      throw new ConflictException(
        `You can have ${MAX_REMINDERS} reminders. Remove one first`,
      );
    }
    await this.reminders.updateOne(
      { username, messageId },
      { $set: { at }, $setOnInsert: { room: message.room } },
      { upsert: true },
    );
    this.live.toUser(username, 'reminders');
    return { at: at.toISOString() };
  }

  async remove(username: string, id: string) {
    await this.reminders.deleteOne({
      username,
      messageId: new Types.ObjectId(id),
    });
    this.live.toUser(username, 'reminders');
  }

  async remindDue() {
    for (;;) {
      const due = await this.reminders
        .find({ at: { $lte: new Date() } })
        .sort({ at: 1 })
        .limit(AT_ONCE);
      for (const reminder of due) {
        const { username, messageId, room, at } = reminder;
        // Not when it was moved to another time in this very moment.
        const { deletedCount } = await this.reminders.deleteOne({
          _id: reminder._id,
          at,
        });
        const message =
          deletedCount && (await this.readable(username, messageId));
        if (message) {
          const text = shortText(message);
          await this.notifications.add(
            [username],
            { type: 'reminder', room, from: message.sender, messageId, text },
            { title: 'Your reminder', body: text },
          );
        }
        this.live.toUser(username, 'reminders');
      }
      if (due.length < AT_ONCE) return;
    }
  }

  async forgetMessages(ids: Types.ObjectId[]) {
    const filter = { messageId: { $in: ids } };
    const people = await this.reminders.distinct('username', filter);
    if (!people.length) return;
    await this.reminders.deleteMany(filter);
    people.forEach((username) => this.live.toUser(username, 'reminders'));
  }

  /** What one person deleted for themselves. */
  async forgetFor(username: string, room: string, messageId: WhichMessages) {
    const { deletedCount } = await this.reminders.deleteMany({
      username,
      room,
      messageId,
    });
    if (deletedCount) this.live.toUser(username, 'reminders');
  }

  async forgetRoom(room: string, username?: string) {
    await this.reminders.deleteMany({ room, ...(username && { username }) });
  }

  async forgetPerson(username: string) {
    await this.reminders.deleteMany({ username });
  }

  /** The message, if this person may still see it. */
  private async readable(username: string, _id: Types.ObjectId) {
    const message = await this.messages.findOne({
      _id,
      deletedAt: { $exists: false },
    });
    const room = message?.room;
    const member = room && (await this.memberships.findOne({ room, username }));
    return member && stillHas(member, message) ? message : null;
  }
}
