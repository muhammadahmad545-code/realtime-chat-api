import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter, Types } from 'mongoose';
import { CANCELLED, EventNews } from '../events/event-news';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RemindersService } from '../reminders/reminders.service';
import { MembersService, NO_ROOM } from '../rooms/members.service';
import { isDirect, Member, Room, stillHas } from '../rooms/rooms.schemas';
import { SavedService } from '../saved/saved.service';
import { StickersService } from '../stickers/stickers.service';
import { NOBODY } from '../users/users.service';
import { filesIn, Message } from './chat.schemas';
import { MessageStore } from './message-store';
import { LOOK_MS } from './message-views';

const AT_ONCE = 200;

/** Deletes messages: for everyone, for one person, or because their time is over. */
@Injectable()
export class RemovalService {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly store: MessageStore,
    private readonly members: MembersService,
    private readonly notifications: NotificationsService,
    private readonly saved: SavedService,
    private readonly reminders: RemindersService,
    private readonly eventNews: EventNews,
    private readonly images: ImagesService,
    private readonly stickers: StickersService,
    private readonly live: LiveService,
  ) {}

  /** Your own messages, or for admins those of people with a lower role. */
  async remove(username: string, id: string) {
    // Also after an admin deleted the chat for themselves: it may have been reported.
    const message = await this.store.find(username, id, true);
    await this.members.needOwnOrRankOver(message, username);
    const { event, content, image, voice, file, sticker } = message;
    const isComing = event && event.startsAt > new Date();
    message.set({
      content: '',
      deletedAt: new Date(),
      image: undefined,
      voice: undefined,
      file: undefined,
      sticker: undefined,
      poll: undefined,
      event: undefined,
      list: undefined,
      location: undefined,
      contact: undefined,
      call: undefined,
      about: undefined,
      game: undefined,
      bill: undefined,
      once: undefined,
      forwarded: undefined,
      reactions: undefined,
      mentions: undefined,
      everyone: undefined,
      replyTo: undefined,
      pinnedAt: undefined,
    });
    await message.save();
    await this.removeFiles({ image, voice, file, sticker });
    // Whoever wanted to come has to know, also when it was cancelled before.
    await this.notifications.forgetMessages(
      [message._id],
      !!isComing && !!event.cancelledAt,
    );
    if (isComing && !event.cancelledAt) {
      const { _id, room, sender } = message;
      await this.eventNews.tell(
        { _id, room, sender, content, event },
        username,
        CANCELLED,
      );
    }
    await this.saved.forgetMessages([message._id]);
    await this.reminders.forgetMessages([message._id]);
    return this.store.showChange(message, 'members');
  }

  /** Takes any message away for one person. The others notice nothing. */
  async hide(username: string, id: string) {
    const message = await this.store.find(username, id, true);
    const { _id, room } = message;
    const changed = await this.messages.findOneAndUpdate(
      { _id },
      { $addToSet: { hiddenFor: username } },
      { returnDocument: 'after' },
    );
    await Promise.all([
      this.notifications.forgetFor(username, room, _id),
      this.saved.forgetFor(username, room, _id),
      this.reminders.forgetFor(username, room, _id),
    ]);
    this.live.toUser(username, 'messages:gone', { room, ids: [id] });
    if (!isDirect(room) || !changed) return;
    const members = await this.memberships.find({ room });
    // What nobody has any more is of no use.
    if (members.every((member) => !stillHas(member, changed))) {
      await this.takeAway({ _id });
    }
  }

  /**
   * Deletes a chat for one person: it leaves their list, and what was written so far is
   * gone for them. The others keep everything. They stay in a group, and the chat comes
   * back with the next message.
   */
  async clear(username: string, room: string) {
    await this.members.need(room, username);
    const chat = await this.rooms.findOne({ name: room });
    if (!chat) throw new NotFoundException(NO_ROOM);
    const upTo = chat.lastMessageId ?? chat._id;
    await this.memberships.updateOne(
      { room, username },
      {
        $max: { clearedUpTo: upTo, hiddenUpTo: upTo },
        $unset: {
          top: 1,
          favourite: 1,
          archived: 1,
          markedUnread: 1,
          lists: 1,
        },
      },
    );
    await Promise.all([
      this.notifications.forgetFor(username, room, { $lte: upTo }),
      this.saved.forgetFor(username, room, { $lte: upTo }),
      this.reminders.forgetFor(username, room, { $lte: upTo }),
    ]);
    this.live.toUser(username, 'messages:gone', {
      room,
      ids: [],
      upTo: upTo.toString(),
    });
    if (isDirect(room)) await this.eraseForBoth(room);
  }

  /** What both people have deleted is of no use to anyone. */
  private async eraseForBoth(room: string) {
    const members = await this.memberships.find({ room });
    const marks = members.map((member) => member.clearedUpTo?.toString());
    if (marks.some((mark) => !mark)) return;
    const oldest = new Types.ObjectId(marks.sort()[0]);
    const filter = { room, _id: { $lte: oldest } };
    while ((await this.takeAway(filter)).length === AT_ONCE);
  }

  /** Really deletes some messages, with their files and everywhere they show. */
  private async takeAway(filter: QueryFilter<Message>) {
    const over = await this.messages.find(filter).limit(AT_ONCE);
    if (!over.length) return over;
    const ids = over.map((message) => message._id);
    // First the message: if this stops halfway, nothing points to a missing file.
    await this.messages.deleteMany({ _id: { $in: ids } });
    await Promise.all([
      this.removeFiles(...over),
      this.notifications.forgetMessages(ids),
      this.saved.forgetMessages(ids),
      this.reminders.forgetMessages(ids),
    ]);
    return over;
  }

  /** Takes messages away whose time is over, with their files and everywhere they show. */
  async removeExpired() {
    for (;;) {
      const over = await this.takeAway({ expiresAt: { $lte: new Date() } });
      const byRoom = new Map<string, string[]>();
      for (const { room, id } of over) {
        byRoom.set(room, [...(byRoom.get(room) ?? []), id]);
      }
      for (const [room, gone] of byRoom) {
        this.live.toMembers(room, 'messages:gone', { room, ids: gone });
      }
      if (over.length < AT_ONCE) return;
    }
  }

  /** Pictures that were looked at are deleted for good. */
  async removeOpened() {
    const over = await this.messages
      .find({
        'once.openedAt': { $lte: new Date(Date.now() - LOOK_MS) },
        image: { $exists: true },
      })
      .limit(AT_ONCE);
    if (!over.length) return;
    await this.messages.updateMany(
      { _id: { $in: over.map((message) => message._id) } },
      { $unset: { image: 1, 'once.openedAt': 1 } },
    );
    await this.images.remove(filesIn(...over));
  }

  /** The conversation stays readable, but nothing in it points to the person any more. */
  async forgetPerson(username: string) {
    await this.messages.updateMany(
      { sender: username },
      { $set: { sender: NOBODY }, $unset: { clientId: 1 } },
    );
    await this.messages.updateMany(
      { 'reactions.username': username },
      { $pull: { reactions: { username } } },
    );
    await this.messages.updateMany(
      { mentions: username },
      { $pull: { mentions: username } },
    );
    // Someone else may take the name later.
    await this.messages.updateMany(
      { hiddenFor: username },
      { $pull: { hiddenFor: username } },
    );
    await this.messages.updateMany(
      { 'poll.votes.username': username },
      { $pull: { 'poll.votes': { username } } },
    );
    await this.messages.updateMany(
      { 'event.answers.username': username },
      { $pull: { 'event.answers': { username } } },
    );
    for (const part of ['by', 'doneBy']) {
      const field = `list.items.${part}`;
      await this.messages.updateMany(
        { [field]: username },
        { $set: { [`list.items.$[mine].${part}`]: NOBODY } },
        { arrayFilters: [{ [`mine.${part}`]: username }] },
      );
    }
    // Nobody can finish a game with someone who is gone.
    await this.messages.updateMany(
      { 'game.players': username, 'game.end': { $exists: false } },
      { $set: { 'game.end': 'stopped' } },
    );
    await this.messages.updateMany(
      { 'game.players': username },
      { $set: { 'game.players.$[mine]': NOBODY } },
      { arrayFilters: [{ mine: username }] },
    );
    await this.messages.updateMany(
      { 'game.winner': username },
      { $set: { 'game.winner': NOBODY } },
    );
    await this.messages.updateMany(
      { 'bill.shares.username': username },
      { $set: { 'bill.shares.$[mine].username': NOBODY } },
      { arrayFilters: [{ 'mine.username': username }] },
    );
    await this.messages.updateMany(
      { 'bill.payer': username },
      { $set: { 'bill.payer': NOBODY } },
    );
    await this.messages.updateMany(
      { contact: username },
      { $set: { contact: NOBODY } },
    );
    await this.saved.forgetPerson(username);
    await this.reminders.forgetPerson(username);
    await this.stickers.forgetPerson(username);
  }

  /** The pictures, recordings and documents of messages that are gone. */
  async removeFiles(
    ...messages: Pick<Message, 'image' | 'voice' | 'file' | 'sticker'>[]
  ) {
    await this.images.remove(filesIn(...messages));
    await this.stickers.release(messages.map((message) => message.sticker));
  }
}
