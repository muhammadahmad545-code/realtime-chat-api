import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { containsText, searching } from '../common/mongo';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MembersService } from '../rooms/members.service';
import { Member, readableBy } from '../rooms/rooms.schemas';
import { UsersService } from '../users/users.service';
import { Message } from './chat.schemas';
import { HistoryDto, Shared } from './dto/chat.dto';
import { MessageStore } from './message-store';
import { MessageViews } from './message-views';

const PAGE_SIZE = 50;
/** Longer pages are cut here, so that one answer never fills the memory. */
const MAX_PAGE_LENGTH = 300_000;
const SEARCH_LIMIT = 40;
const SEARCH_MS = 2000;
const SHARED_PAGE = 30;
/** What to look for in each part of the shared things of a chat. */
const SHARED_FILTER: Record<Shared, object> = {
  pictures: { image: { $exists: true }, once: { $exists: false } },
  files: { file: { $exists: true } },
  recordings: { voice: { $exists: true } },
  links: { content: /https?:\/\/[^\s<>"]/i },
};

/** Everything in a message that people wrote themselves. */
const SEARCHED = [
  'content',
  'file.name',
  'list.items.text',
  'poll.options',
  'event.place',
];
const says = (text: string) => ({
  $or: SEARCHED.map((where) => ({ [where]: containsText(text) })),
});

/** Reading and searching what was written, and who has read how far. */
@Injectable()
export class ReadingService {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly store: MessageStore,
    private readonly views: MessageViews,
    private readonly members: MembersService,
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
    private readonly live: LiveService,
  ) {}

  /** One page of messages, oldest first. */
  async history(
    username: string,
    room: string,
    { before, after, around, limit = PAGE_SIZE }: HistoryDto = {},
  ) {
    const me = await this.members.need(room, username);
    if (around) {
      const [older, newer] = await Promise.all([
        this.page(me, 'older', around, Math.ceil(limit / 2)),
        this.page(me, 'newer', around, Math.ceil(limit / 2), true),
      ]);
      return {
        messages: await this.views.present([...older.found, ...newer.found]),
        hasMore: older.more,
        hasNewer: newer.more,
      };
    }
    const { found, more } = after
      ? await this.page(me, 'newer', after, limit)
      : await this.page(me, 'older', before, limit);
    return {
      messages: await this.views.present(found),
      hasMore: after ? true : more,
      hasNewer: after ? more : !!before,
    };
  }

  private async page(
    me: Member,
    direction: 'older' | 'newer',
    from: string | undefined,
    size: number,
    included = false,
  ) {
    const older = direction === 'older';
    const compare = older ? '$lt' : included ? '$gte' : '$gt';
    const found = await this.messages
      .find({
        $and: [
          readableBy([me]),
          from ? { _id: { [compare]: new Types.ObjectId(from) } } : {},
        ],
      })
      .sort({ _id: older ? -1 : 1 })
      .limit(size + 1);
    let length = 0;
    const fits = found.findIndex(
      (message, i) =>
        i > 0 && (length += JSON.stringify(message).length) > MAX_PAGE_LENGTH,
    );
    const page = found.slice(0, fits < 0 ? size : Math.min(fits, size));
    const more = found.length > page.length;
    return { found: older ? page.reverse() : page, more };
  }

  async pins(username: string, room: string) {
    const me = await this.members.need(room, username);
    return this.views.present(
      await this.messages
        .find({ ...readableBy([me]), pinnedAt: { $exists: true } })
        .sort({ pinnedAt: -1 }),
    );
  }

  /** The newest messages that contain the text. */
  async search(username: string, room: string, text: string) {
    const me = await this.members.need(room, username);
    const found = await this.found([me], text);
    return this.views.present(found);
  }

  /** The same in all rooms and conversations this person is in. */
  async searchAll(username: string, text: string) {
    const mine = await this.memberships.find({ username });
    const found = await this.found(mine, text);
    return this.store.withChats(found, username);
  }

  private found(members: Member[], text: string) {
    return searching(
      this.messages
        .find({ $and: [readableBy(members), says(text)] })
        .sort({ _id: -1 })
        .limit(SEARCH_LIMIT)
        .maxTimeMS(SEARCH_MS),
    );
  }

  /** Pictures, recordings or links that were sent in a room, newest first. */
  async shared(username: string, room: string, kind: Shared, before?: string) {
    const me = await this.members.need(room, username);
    const found = await searching(
      this.messages
        .find({
          $and: [
            readableBy([me]),
            SHARED_FILTER[kind],
            before ? { _id: { $lt: new Types.ObjectId(before) } } : {},
          ],
          deletedAt: { $exists: false },
        })
        .sort({ _id: -1 })
        .limit(SHARED_PAGE + 1)
        .maxTimeMS(SEARCH_MS),
    );
    return {
      messages: await this.views.present(found.slice(0, SHARED_PAGE)),
      hasMore: found.length > SHARED_PAGE,
    };
  }

  // ---- Read marks ----

  /** Remembers that someone has read up to a message. False if it is not in the room. */
  async markSeen(username: string, room: string, messageId: string) {
    const _id = new Types.ObjectId(messageId);
    if (!(await this.messages.exists({ _id, room }))) return false;
    // $max: reading an old message never moves the mark back.
    const { matchedCount } = await this.memberships.updateOne(
      { room, username },
      { $max: { readUpTo: _id }, $unset: { markedUnread: 1 } },
    );
    if (!matchedCount) return false;
    await this.notifications.readUpTo(username, room, _id);
    if (!(await this.users.hides('reading', username))) {
      this.live.showSeen(room, { room, username, messageId });
    }
    // Clears the unread count on their other devices.
    this.live.toUser(username, 'read', { room });
    return true;
  }

  /** Marks everything in a room as read, without opening it. */
  async readAll(username: string, room: string) {
    await this.members.need(room, username);
    const last = await this.messages.findOne({ room }).sort({ _id: -1 });
    if (last) {
      await this.markSeen(username, room, last.id);
      return;
    }
    await this.memberships.updateOne(
      { room, username },
      { $unset: { markedUnread: 1 } },
    );
    this.live.toUser(username, 'read', { room });
  }

  /** A reminder for later. The others still see that you have read the messages. */
  async markUnread(username: string, room: string) {
    await this.members.need(room, username);
    await this.memberships.updateOne(
      { room, username },
      { $set: { markedUnread: true } },
    );
    this.live.toUser(username, 'rooms');
  }

  /**
   * Everyone's read position in a room: username to message id. Without those who do not
   * show it, and nobody else's for someone who does not.
   */
  async readersOf(room: string, me: string): Promise<Record<string, string>> {
    const members = await this.memberships.find({
      room,
      readUpTo: { $exists: true },
    });
    const hiding = await this.users.hiding('reading', [
      me,
      ...members.map((member) => member.username),
    ]);
    const shown = members.filter(
      ({ username }) =>
        username === me || !(hiding.has(username) || hiding.has(me)),
    );
    return Object.fromEntries(
      shown.map((member) => [member.username, member.readUpTo!.toString()]),
    );
  }
}
