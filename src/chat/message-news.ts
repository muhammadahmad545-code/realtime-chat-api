import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { DirectService } from '../direct/direct.service';
import {
  linkTo,
  NotificationsService,
  tagOf,
} from '../notifications/notifications.service';
import { PushService } from '../push/push.service';
import { MembersService } from '../rooms/members.service';
import { isDirect, Member } from '../rooms/rooms.schemas';
import { NOBODY } from '../users/users.service';
import { shortText } from './chat.schemas';
import { MAX_MENTIONS, namesIn } from './message-content';
import { MessageView } from './message-views';

const called = (names: string[]) => ({
  username: { $in: names },
  notify: { $ne: 'off' as const },
});

/** Who hears about a message, and how. */
@Injectable()
export class MessageNews {
  constructor(
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly members: MembersService,
    private readonly direct: DirectService,
    private readonly notifications: NotificationsService,
    private readonly push: PushService,
  ) {}

  /** Notifies the people a message is meant for, unless they turned the chat off. */
  async tellPeople(message: MessageView, title: string) {
    const { room, sender, mentions, everyone, replyTo } = message;
    const answered = replyTo && replyTo.sender !== NOBODY ? replyTo.sender : '';
    const wanted = [...new Set([...mentions, answered])].filter(
      (name) => name && name !== sender,
    );
    const listening = await this.memberships.find({
      room,
      username: { $ne: sender },
      ...(everyone
        ? { notify: { $ne: 'off' } }
        : {
            $or: [{ notify: 'all', archived: { $ne: true } }, called(wanted)],
          }),
    });
    const blocked = await this.direct.whoBlocked(
      sender,
      listening.map((member) => member.username),
    );
    const all = listening
      .map((member) => member.username)
      .filter((name) => !blocked.has(name));
    this.push.tell(all, {
      title: isDirect(room) ? message.name : `${message.name} in ${title}`,
      body: shortText(message),
      tag: tagOf(room),
      url: linkTo(room, message._id),
    });
    // Every message there is for the other person already.
    if (isDirect(room)) return;
    const names = everyone ? all : all.filter((name) => wanted.includes(name));
    await this.notify(message, names);
  }

  /** A name that was only written when the message was changed. */
  async tellNewNames(message: MessageView, before: string[]) {
    const { room, sender, mentions } = message;
    const names = mentions.filter(
      (name) => name !== sender && !before.includes(name),
    );
    if (!names.length || isDirect(room)) return;
    const [listening, blocked] = await Promise.all([
      this.memberships.find({ room, ...called(names) }),
      this.direct.whoBlocked(sender, names),
    ]);
    await this.notify(
      message,
      listening
        .map(({ username }) => username)
        .filter((name) => !blocked.has(name)),
    );
  }

  /** On their activity page: someone wrote their name or answered them. */
  private async notify(message: MessageView, names: string[]) {
    const { room, sender, mentions, everyone } = message;
    const isCalled = (name: string) => everyone || mentions.includes(name);
    const details = {
      room,
      from: sender,
      messageId: new Types.ObjectId(message._id),
      text: shortText(message),
    };
    await this.notifications.add(names.filter(isCalled), {
      ...details,
      type: message.bill ? 'bill' : 'mention',
    });
    await this.notifications.add(
      names.filter((name) => !isCalled(name)),
      { ...details, type: 'reply' },
    );
  }

  async mentionsIn(room: string, content: string) {
    const members = await this.members.among(room, namesIn(content));
    const names = members.map((member) => member.username);
    return names.length ? names.slice(0, MAX_MENTIONS) : undefined;
  }
}
