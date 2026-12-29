import { Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { RateLimiter } from '../common/rate-limiter';
import { DirectService } from '../direct/direct.service';
import { LiveService } from '../live/live.service';
import { Member, stillHas } from '../rooms/rooms.schemas';
import { Message, MessageDocument, NOT_DELETED } from './chat.schemas';
import { MessageViews } from './message-views';

export const messageGone = () =>
  new NotFoundException('This message does not exist any more');

/** Longer pages of a chat are cut here, so that one answer never fills the memory. */
export const MAX_PAGE_LENGTH = 300_000;
/** The same for what is collected from all chats. Hundreds of normal messages fit in. */
const MAX_LIST_LENGTH = 1_500_000;

/** Those from the beginning that are not too long together, and always the first. */
export function fitting(found: MessageDocument[], most: number) {
  let length = 0;
  const end = found.findIndex(
    (message, i) => (length += JSON.stringify(message).length) > most && i > 0,
  );
  return end < 0 ? found : found.slice(0, end);
}

/** Finds one message, changes it, and shows the change to everyone who has it. */
@Injectable()
export class MessageStore implements OnModuleInit {
  private readonly changeLimit = new RateLimiter(40, 10_000);
  /** By message: what is being told about it right now. */
  private readonly showing = new Map<string, Promise<unknown>>();

  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly views: MessageViews,
    private readonly direct: DirectService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.messages.init();
  }

  /** A message in a room this person is in. The same answer for every other case. */
  async find(
    username: string,
    id: string,
    alsoCleared = false,
  ): Promise<MessageDocument> {
    this.changeLimit.check(
      username,
      'You are going too fast. Wait a few seconds.',
    );
    const message = await this.readable(username, id, alsoCleared);
    if (!message) throw messageGone();
    return message;
  }

  /** The message, if this person may still see it. */
  async readable(
    username: string,
    id: string | Types.ObjectId,
    alsoCleared = false,
  ): Promise<MessageDocument | null> {
    const message = await this.messages.findOne({
      _id: new Types.ObjectId(id),
      ...NOT_DELETED,
    });
    if (!message) return null;
    const { room } = message;
    const member = await this.memberships.findOne({ room, username });
    return member && (alsoCleared || stillHas(member, message))
      ? message
      : null;
  }

  /** Changes a message, unless it was deleted a moment ago. */
  async change(message: MessageDocument, update: object) {
    const changed = await this.messages.findOneAndUpdate(
      { _id: message._id, ...NOT_DELETED },
      update,
      { returnDocument: 'after' },
    );
    if (!changed) {
      throw messageGone();
    }
    return changed;
  }

  async showChange(message: MessageDocument, to: 'members' | 'viewers') {
    const before = this.showing.get(message.id);
    const now = this.showNewest(message, to, before);
    this.showing.set(message.id, now);
    try {
      return await now;
    } finally {
      if (this.showing.get(message.id) === now) this.showing.delete(message.id);
    }
  }

  /** One after the other: when two people vote at once, the older view never comes last. */
  private async showNewest(
    message: MessageDocument,
    to: 'members' | 'viewers',
    before?: Promise<unknown>,
  ) {
    await before?.catch(() => {});
    const newest = await this.messages.findById(message._id);
    const [view] = await this.views.present([newest ?? message]);
    // Room lists show the last message, so they must hear about new text too.
    if (to === 'members') {
      this.live.toMembers(message.room, 'message:update', view);
    } else this.live.toViewers(message.room, 'message:update', view);
    return view;
  }

  /** For a list with messages of several chats: each with the chat that it is from. */
  async withChats(all: MessageDocument[], username: string) {
    const found = fitting(all, MAX_LIST_LENGTH);
    const [messages, chat] = await Promise.all([
      this.views.present(found),
      this.direct.chatsCalled(
        found.map((message) => message.room),
        username,
      ),
    ]);
    return messages.map((message) => ({ message, room: chat(message.room) }));
  }

  /** The same by the id of the message, without those that were deleted. */
  async byId(ids: Types.ObjectId[], username: string) {
    const found = await this.messages
      .find({
        _id: { $in: ids },
        ...NOT_DELETED,
      })
      .sort({ _id: -1 });
    const all = await this.withChats(found, username);
    return new Map(all.map((one) => [one.message._id, one]));
  }
}
