import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Message } from '../chat/chat.schemas';
import { ChatService } from '../chat/chat.service';
import { MessageViews } from '../chat/message-views';
import { DirectService } from '../direct/direct.service';
import { MembersService } from '../rooms/members.service';
import { Member, readableBy } from '../rooms/rooms.schemas';
import { NOBODY } from '../users/users.service';

const LIST_SIZE = 100;
const NOT_PAID = { $exists: false };

/** Who still has to give money back to whom. The app never moves any money itself. */
@Injectable()
export class BillsService {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly chat: ChatService,
    private readonly members: MembersService,
    private readonly views: MessageViews,
    private readonly direct: DirectService,
  ) {}

  /** For yourself, or for anyone when you paid the bill. */
  async pay(username: string, id: string, who: string, paid: boolean) {
    const message = await this.chat.find(username, id);
    const { bill, sender, room, _id } = message;
    if (!bill) throw new BadRequestException('This message is not a bill');
    // Also when nobody can write here any more: money given back is a fact.
    await this.members.need(room, username);
    if (who !== username && sender !== username) {
      throw new ForbiddenException('Only the person who paid can say that');
    }
    if (who === sender || !bill.shares.some((one) => one.username === who)) {
      throw new BadRequestException('They have no part to pay here');
    }
    const mark = 'bill.shares.$[one].paidAt';
    const changed = await this.messages.findOneAndUpdate(
      { _id, bill: { $exists: true } },
      paid ? { $set: { [mark]: new Date() } } : { $unset: { [mark]: 1 } },
      {
        returnDocument: 'after',
        arrayFilters: [
          { 'one.username': who, ...(paid && { 'one.paidAt': NOT_PAID }) },
        ],
      },
    );
    if (!changed) throw new BadRequestException('This bill was deleted');
    await this.chat.keepWhileOpen(changed);
    // Everywhere: it may be on someone's list of open bills.
    return this.chat.showChange(changed, 'members');
  }

  /** What you still owe and what others owe you, in all your chats. */
  async open(username: string) {
    const mine = await this.memberships.find({ username });
    const found = await this.messages
      .find({
        $and: [
          readableBy(mine),
          {
            $or: [
              {
                sender: username,
                'bill.shares': { $elemMatch: { paidAt: NOT_PAID } },
              },
              {
                sender: { $ne: NOBODY },
                'bill.shares': { $elemMatch: { username, paidAt: NOT_PAID } },
              },
            ],
          },
        ],
        deletedAt: { $exists: false },
      })
      .sort({ _id: -1 })
      .limit(LIST_SIZE);
    const [messages, chat] = await Promise.all([
      this.views.present(found),
      this.direct.chatsCalled(
        found.map((message) => message.room),
        username,
      ),
    ]);
    return messages.map((message) => ({ message, room: chat(message.room) }));
  }
}
