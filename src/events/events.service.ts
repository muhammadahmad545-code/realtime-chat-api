import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Answer, Message } from '../chat/chat.schemas';
import { ChatService } from '../chat/chat.service';
import { MessageViews } from '../chat/message-views';
import { DirectService } from '../direct/direct.service';
import { MembersService } from '../rooms/members.service';
import { Member, Room } from '../rooms/rooms.schemas';
import { CANCELLED, EventNews } from './event-news';

const LIST_SIZE = 50;
/** Shown a little longer, for people who are late. */
const STILL_ON_MS = 3 * 60 * 60_000;

/** What happens to an event after it was sent to a chat like any other message. */
@Injectable()
export class EventsService {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    private readonly chat: ChatService,
    private readonly members: MembersService,
    private readonly views: MessageViews,
    private readonly direct: DirectService,
    private readonly news: EventNews,
  ) {}

  /** Replaces what this person answered before; without an answer it is taken back. */
  async answer(username: string, id: string, answer?: Answer) {
    const message = await this.find(username, id);
    await this.members.needVoice(message.room, username);
    const mine = answer ? [{ username, answer }] : [];
    // In one step, so two quick clicks can never leave two answers.
    const changed = await this.messages.findOneAndUpdate(
      {
        _id: message._id,
        deletedAt: { $exists: false },
        'event.cancelledAt': { $exists: false },
        'event.startsAt': { $gt: new Date(Date.now() - STILL_ON_MS) },
      },
      [
        {
          $set: {
            'event.answers': {
              $concatArrays: [
                {
                  $filter: {
                    input: '$event.answers',
                    cond: { $ne: ['$$this.username', { $literal: username }] },
                  },
                },
                { $literal: mine },
              ],
            },
          },
        },
      ],
      { returnDocument: 'after', updatePipeline: true },
    );
    if (!changed) {
      throw new BadRequestException('This event is over or was cancelled');
    }
    return this.chat.showChange(changed, 'viewers');
  }

  /** Whoever made it, or admins. Everyone who wanted to come is told. */
  async cancel(username: string, id: string) {
    const message = await this.find(username, id);
    if (message.sender !== username) {
      await this.members.needRankOver(message.room, username, message.sender);
    }
    const before = await this.messages.findOneAndUpdate(
      {
        _id: message._id,
        deletedAt: { $exists: false },
        'event.cancelledAt': { $exists: false },
      },
      {
        $set: { 'event.cancelledAt': new Date() },
        $unset: { 'event.remindAt': 1 },
      },
      { returnDocument: 'before' },
    );
    const now = await this.messages.findById(message._id);
    if (!now?.event) throw new NotFoundException(GONE);
    if (before) {
      await this.news.tell(before, username, CANCELLED);
    }
    // Everywhere: it may be on someone's list of what is coming up.
    return this.chat.showChange(now, 'members');
  }

  /** What is coming up, soonest first: in one chat, or in all of them. */
  async upcoming(username: string, room?: string) {
    if (room) await this.members.need(room, username);
    const mine = room
      ? [room]
      : (await this.memberships.find({ username })).map((m) => m.room);
    const found = await this.messages
      .find({
        room: { $in: mine },
        'event.startsAt': { $gt: new Date(Date.now() - STILL_ON_MS) },
        'event.cancelledAt': { $exists: false },
        deletedAt: { $exists: false },
      })
      .sort({ 'event.startsAt': 1 })
      .limit(LIST_SIZE);
    const [messages, rooms] = await Promise.all([
      this.views.present(found),
      this.rooms.find({ name: { $in: found.map((message) => message.room) } }),
    ]);
    const people = await this.direct.peopleIn(rooms, username);
    return messages.map((message) => ({
      message,
      room: { name: message.room, person: people.get(message.room) ?? null },
    }));
  }

  /** Half an hour before it starts. */
  async remindDue() {
    for (;;) {
      const message = await this.messages.findOneAndUpdate(
        { 'event.remindAt': { $lte: new Date() } },
        { $unset: { 'event.remindAt': 1 } },
      );
      if (!message) return;
      const { event } = message;
      if (!event || message.deletedAt) continue;
      const minutes = Math.round(
        (event.startsAt.getTime() - Date.now()) / 60_000,
      );
      // The server was off for a while, and it is too late.
      if (minutes < 0) continue;
      await this.news.tell(
        message,
        null,
        minutes < 2
          ? 'This event starts now'
          : `This event starts in ${minutes} minutes`,
      );
    }
  }

  private async find(username: string, id: string) {
    const message = await this.chat.find(username, id);
    if (!message.event) {
      throw new BadRequestException('This message is not an event');
    }
    return message;
  }
}

const GONE = 'This message does not exist any more';
