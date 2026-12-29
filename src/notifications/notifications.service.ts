import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter, Types } from 'mongoose';
import { isDuplicateKey } from '../common/mongo';
import type { WhichMessages } from '../common/mongo';
import { LiveService } from '../live/live.service';
import { Note, PushService } from '../push/push.service';
import { Room, titleOf } from '../rooms/rooms.schemas';
import { PublicUser, UsersService } from '../users/users.service';
import {
  Notification,
  NotificationDocument,
  NotificationType,
} from './notification.schema';

const PAGE_SIZE = 50;
const TEXT_LENGTH = 140;

export interface NotificationView {
  _id: string;
  type: NotificationType;
  room: string;
  /** What the group is called. Empty for a conversation between two people. */
  title: string;
  from: Pick<PublicUser, 'username' | 'name' | 'avatar'>;
  messageId: string | null;
  text: string;
  read: boolean;
  createdAt: string;
}
type New = Pick<Notification, 'type' | 'room' | 'from'> & {
  messageId?: Types.ObjectId;
  text?: string;
};

@Injectable()
export class NotificationsService implements OnModuleInit {
  constructor(
    @InjectModel(Notification.name)
    private readonly notifications: Model<Notification>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    private readonly users: UsersService,
    private readonly live: LiveService,
    private readonly push: PushService,
  ) {}

  async onModuleInit() {
    await this.notifications.init();
  }

  async list(username: string) {
    const [found, unread] = await Promise.all([
      this.notifications
        .find({ to: username })
        .sort({ createdAt: -1 })
        .limit(PAGE_SIZE),
      this.notifications.countDocuments({ to: username, read: false }),
    ]);
    return { items: await this.present(found), unread };
  }

  /** With `push`, people hear about it while the website is closed too. */
  async add(
    people: string[],
    details: New,
    push?: Pick<Note, 'title' | 'body'>,
  ) {
    if (!people.length) return;
    const text = (details.text ?? '').slice(0, TEXT_LENGTH);
    const saved = await this.notifications.insertMany(
      people.map((to) => ({ ...details, text, to })),
    );
    const views = await this.present(saved);
    views.forEach((view, i) =>
      this.live.toUser(people[i], 'notification', view),
    );
    if (push) {
      const { type, room, messageId } = details;
      this.push.tell(
        people,
        {
          ...push,
          tag: `${type}:${room}:${messageId?.toString() ?? ''}`,
          url: messageId ? linkTo(room, messageId.toString()) : '/activity',
        },
        // They chose this moment themselves.
        type === 'reminder',
      );
    }
  }

  /** False when they already have an open invitation to this group. */
  async invite(to: string, room: string, from: string) {
    try {
      const [people, group] = await Promise.all([
        this.users.publicOf([from]),
        this.rooms.findOne({ name: room }),
      ]);
      await this.add(
        [to],
        { type: 'invite', room, from },
        {
          title: `${people.get(from)?.name ?? from} invites you to ${group ? titleOf(group) : 'a group'}`,
          body: 'Open Activity to answer',
        },
      );
    } catch (error) {
      // They have an invitation to this group already.
      if (!isDuplicateKey(error)) throw error;
    }
  }

  async isInvited(to: string, room: string): Promise<boolean> {
    return !!(await this.notifications.exists({ to, room, type: 'invite' }));
  }

  async removeInvite(to: string, room: string) {
    const { deletedCount } = await this.notifications.deleteOne({
      to,
      room,
      type: 'invite',
    });
    if (deletedCount) this.live.toUser(to, 'notifications');
  }

  async readAll(to: string) {
    await this.notifications.updateMany(
      { to, read: false },
      { $set: { read: true } },
    );
    this.live.toUser(to, 'notifications');
  }

  /** Reading a message also deals with its notification. */
  async readUpTo(to: string, room: string, messageId: Types.ObjectId) {
    const { modifiedCount } = await this.notifications.updateMany(
      {
        to,
        room,
        read: false,
        type: { $in: ['mention', 'bill', 'reply'] },
        messageId: { $lte: messageId },
      },
      { $set: { read: true } },
    );
    if (modifiedCount) this.live.toUser(to, 'notifications');
  }

  /** The text must not stay readable after a message is gone. */
  async forgetMessages(ids: Types.ObjectId[], keepEventNews = false) {
    const keep: NotificationType[] = keepEventNews
      ? ['report', 'event']
      : ['report'];
    await this.forget({ messageId: { $in: ids }, type: { $nin: keep } });
  }

  /** Someone deleted a chat for themselves. Reports still have to be handled. */
  async forgetFor(to: string, room: string, messageId: WhichMessages) {
    await this.forget({
      to,
      room,
      messageId,
      type: { $ne: 'report' },
    });
  }

  async forgetRoom(room: string, username?: string) {
    await this.forget(username ? { room, to: username } : { room });
  }

  async forgetPerson(username: string) {
    await this.forget({ $or: [{ to: username }, { from: username }] });
  }

  async forgetInvitesFrom(from: string, to: string) {
    await this.forget({ from, to, type: 'invite' });
  }

  /** Invitations are only as good as the right to send them. */
  async forgetInvitesTo(room: string, from: QueryFilter<Notification>['from']) {
    await this.forget({ room, from, type: 'invite' });
  }

  /** What was edited away must not stay readable here. */
  async changeText(messageId: Types.ObjectId, text: string, called?: string[]) {
    if (called) {
      await this.forget({ messageId, type: 'mention', to: { $nin: called } });
    }
    const filter = {
      messageId,
      type: { $in: ['mention', 'bill', 'reply', 'reminder'] as const },
    };
    const people = await this.notifications.distinct('to', filter);
    if (!people.length) return;
    await this.notifications.updateMany(filter, {
      $set: { text: text.slice(0, TEXT_LENGTH) },
    });
    people.forEach((to) => this.live.toUser(to, 'notifications'));
  }

  /** An open activity page must not go on showing what is gone. */
  private async forget(filter: QueryFilter<Notification>) {
    const people = await this.notifications.distinct('to', filter);
    if (!people.length) return;
    await this.notifications.deleteMany(filter);
    people.forEach((to) => this.live.toUser(to, 'notifications'));
  }

  private async present(
    items: NotificationDocument[],
  ): Promise<NotificationView[]> {
    const [people, rooms] = await Promise.all([
      this.users.publicOf(items.map((item) => item.from)),
      this.rooms.find({ name: { $in: items.map((item) => item.room) } }),
    ]);
    const titles = new Map(rooms.map((room) => [room.name, titleOf(room)]));
    return items.map((item) => ({
      _id: item.id,
      type: item.type,
      room: item.room,
      title: titles.get(item.room) ?? '',
      from: {
        username: item.from,
        name: people.get(item.from)?.name ?? item.from,
        avatar: people.get(item.from)?.avatar ?? null,
      },
      messageId: item.messageId?.toString() ?? null,
      text: item.text,
      read: item.read,
      createdAt: item.createdAt.toISOString(),
    }));
  }
}

/** A newer notification of the same chat takes the place of the one before. */
export const tagOf = (room: string) => `chat:${room}`;

/** The page of the website that shows a message. */
export const linkTo = (room: string, messageId: string) =>
  `/chat/${encodeURIComponent(room)}?message=${messageId}`;
