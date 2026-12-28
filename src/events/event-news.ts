import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Message } from '../chat/chat.schemas';
import { DirectService } from '../direct/direct.service';
import { NotificationsService } from '../notifications/notifications.service';
import { isDirect, Member, stillHas } from '../rooms/rooms.schemas';

export const CANCELLED = 'This event was cancelled';

/** Tells people about an event they want to come to. */
@Injectable()
export class EventNews {
  constructor(
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly direct: DirectService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Those who come, or may come, and are still in the chat. */
  async tell(
    {
      _id,
      room,
      sender,
      content,
      event,
      hiddenFor,
    }: Pick<
      Message & { _id: Types.ObjectId },
      '_id' | 'room' | 'sender' | 'content' | 'event' | 'hiddenFor'
    >,
    by: string | null,
    news: string,
  ) {
    const coming = event!.answers
      .filter(({ username, answer }) => answer !== 'no' && username !== by)
      .map(({ username }) => username);
    const [members, blocked] = await Promise.all([
      this.memberships.find({
        room,
        username: { $in: coming },
        notify: { $ne: 'off' },
      }),
      by && isDirect(room)
        ? this.direct.whoBlocked(by, coming)
        : new Set<string>(),
    ]);
    await this.notifications.add(
      members
        .filter((member) => stillHas(member, { _id, hiddenFor }))
        .map((member) => member.username)
        .filter((username) => !blocked.has(username)),
      {
        type: 'event',
        room,
        from: by ?? sender,
        messageId: _id,
        text: `${news}: ${content}`,
      },
      { title: content, body: news },
    );
  }
}
