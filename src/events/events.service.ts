import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Answer, Message } from '../chat/chat.schemas';
import { messageGone, MessageStore } from '../chat/message-store';
import { MAX_EVENT_MINUTES } from '../chat/dto/chat.dto';
import { MembersService } from '../rooms/members.service';
import { Member, readableBy } from '../rooms/rooms.schemas';
import { CANCELLED, EventNews } from './event-news';
import { replaceMine } from '../common/mongo';

const LIST_SIZE = 50;
/** Shown a little longer, for people who are late. */
const STILL_ON_MS = 3 * 60 * 60_000;

/** Until it ends, or for a few hours where nobody said how long it takes. */
const stillOn = () => ({
  $or: [
    { 'event.endsAt': { $gt: new Date() } },
    {
      'event.endsAt': { $exists: false },
      'event.startsAt': { $gt: new Date(Date.now() - STILL_ON_MS) },
    },
  ],
});

/** What happens to an event after it was sent to a chat like any other message. */
@Injectable()
export class EventsService {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly store: MessageStore,
    private readonly members: MembersService,
    private readonly news: EventNews,
  ) {}

  /** Replaces what this person answered before; without an answer it is taken back. */
  async answer(username: string, id: string, answer?: Answer) {
    const message = await this.find(username, id);
    await this.members.needVoice(message.room, username);
    const mine = answer ? [{ username, answer }] : [];
    const changed = await this.messages.findOneAndUpdate(
      {
        _id: message._id,
        deletedAt: { $exists: false },
        'event.cancelledAt': { $exists: false },
        ...stillOn(),
      },
      replaceMine('event.answers', username, mine),
      { returnDocument: 'after', updatePipeline: true },
    );
    if (!changed) {
      throw new BadRequestException('This event is over or was cancelled');
    }
    return this.store.showChange(changed, 'viewers');
  }

  /** Whoever made it, or admins. Everyone who wanted to come is told. */
  async cancel(username: string, id: string) {
    const message = await this.find(username, id);
    await this.members.needOwnOrRankOver(message, username);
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
    if (!now?.event) throw messageGone();
    if (before) {
      await this.news.tell(before, username, CANCELLED);
    }
    // Everywhere: it may be on someone's list of what is coming up.
    return this.store.showChange(now, 'members');
  }

  /** What is coming up, soonest first: in one chat, or in all of them. */
  async upcoming(username: string, room?: string) {
    const mine = room
      ? [await this.members.need(room, username)]
      : await this.memberships.find({ username });
    const found = await this.messages
      .find({
        ...readableBy(mine),
        $and: [stillOn()],
        // Says nothing new, but only with this can the index be used.
        'event.startsAt': {
          $gt: new Date(Date.now() - MAX_EVENT_MINUTES * 60_000),
        },
        'event.cancelledAt': { $exists: false },
        deletedAt: { $exists: false },
      })
      .sort({ 'event.startsAt': 1 })
      .limit(LIST_SIZE);
    return this.store.withChats(found, username);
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
    const message = await this.store.find(username, id);
    if (!message.event) {
      throw new BadRequestException('This message is not an event');
    }
    return message;
  }
}
