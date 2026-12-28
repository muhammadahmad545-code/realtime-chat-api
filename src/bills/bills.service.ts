import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Message, MessageDocument } from '../chat/chat.schemas';
import { MessageStore } from '../chat/message-store';
import { payerOf } from '../chat/message-views';
import { MembersService } from '../rooms/members.service';
import { Member, readableBy, Room } from '../rooms/rooms.schemas';
import { NOBODY } from '../users/users.service';
import { goneAfter } from '../chat/message-content';

const LIST_SIZE = 100;
const NOT_PAID = { paidAt: { $exists: false } };

/** Who still has to give money back to whom. The app never moves any money itself. */
@Injectable()
export class BillsService {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly store: MessageStore,
    private readonly members: MembersService,
  ) {}

  /** For yourself, or for anyone when they pay it to you or you made a bill nobody has paid. */
  async pay(username: string, id: string, share: number, paid: boolean) {
    const message = await this.store.find(username, id);
    const { bill, sender, room, _id } = message;
    if (!bill) throw new BadRequestException('This message is not a bill');
    // Also when nobody can write here any more: money given back is a fact.
    await this.members.need(room, username);
    const payer = payerOf(sender, bill);
    const who = bill.shares[share]?.username;
    if (!who) throw new BadRequestException('This part does not exist');
    if (who !== username && (payer || sender) !== username) {
      throw new ForbiddenException('You can only tick your own part');
    }
    if (who === payer) {
      throw new BadRequestException(
        'This person does not have to pay anything here',
      );
    }
    const mark = `bill.shares.${share}.paidAt`;
    const changed = await this.messages.findOneAndUpdate(
      { _id, bill: { $exists: true } },
      // The first tick counts, when two people do it at once.
      paid ? { $min: { [mark]: new Date() } } : { $unset: { [mark]: 1 } },
      { returnDocument: 'after' },
    );
    if (!changed) throw new BadRequestException('This bill was deleted');
    await this.keepWhileOpen(changed);
    // Everywhere: it may be on someone's list of open bills.
    return this.store.showChange(changed, 'members');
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
                $or: [
                  { 'bill.payer': username },
                  { sender: username, 'bill.payer': { $exists: false } },
                ],
                'bill.shares': { $elemMatch: NOT_PAID },
              },
              {
                // Nobody can give money back to someone who is gone.
                $nor: [
                  { 'bill.payer': NOBODY },
                  { sender: NOBODY, 'bill.payer': { $exists: false } },
                ],
                'bill.shares': { $elemMatch: { username, ...NOT_PAID } },
              },
            ],
          },
        ],
        'bill.amount': { $exists: true },
        deletedAt: { $exists: false },
      })
      .sort({ _id: -1 })
      .limit(LIST_SIZE);
    return this.store.withChats(found, username);
  }

  /** In a chat where messages disappear, a bill only does after everyone has paid. */
  private async keepWhileOpen(message: MessageDocument) {
    const { _id, room, bill } = message;
    const chat = await this.rooms.findOne({ name: room });
    const isOpen = { 'bill.shares': { $elemMatch: NOT_PAID } };
    const paid = !!bill?.shares.every((share) => share.paidAt);
    // Bills from before that was turned on stay, like all other messages.
    const expiresAt =
      paid && chat && bill?.disappears ? goneAfter(chat) : undefined;
    // Somebody may have changed it in the meantime.
    await this.messages.updateOne(
      paid ? { _id, $nor: [isOpen] } : { _id, ...isOpen },
      expiresAt ? { $set: { expiresAt } } : { $unset: { expiresAt: 1 } },
    );
    message.expiresAt = expiresAt;
  }
}
