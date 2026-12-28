import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Message, MessageDocument } from '../chat/chat.schemas';
import { newItem } from '../chat/message-content';
import { MessageStore } from '../chat/message-store';
import { MAX_LIST_ITEMS } from '../chat/dto/chat.dto';
import { MembersService } from '../rooms/members.service';

/** What happens to a list after it was sent to a chat like any other message. */
@Injectable()
export class ListsService {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    private readonly store: MessageStore,
    private readonly members: MembersService,
  ) {}

  /** Ticks something off, or puts it back. Whoever did it first stays the one who did it. */
  async tick(username: string, id: string, item: string, done: boolean) {
    const message = await this.find(username, id);
    await this.members.needVoice(message.room, username);
    needItem(message, item);
    return this.change(
      message,
      done
        ? { $set: { 'list.items.$[one].doneBy': username } }
        : { $unset: { 'list.items.$[one].doneBy': 1 } },
      [{ 'one.id': item, ...(done && { 'one.doneBy': { $exists: false } }) }],
    );
  }

  async add(username: string, id: string, text: string) {
    const message = await this.find(username, id);
    await this.members.needPen(message.room, username);
    const last = `list.items.${MAX_LIST_ITEMS - 1}`;
    const changed = await this.messages.findOneAndUpdate(
      {
        _id: message._id,
        deletedAt: { $exists: false },
        [last]: { $exists: false },
      },
      { $push: { 'list.items': newItem(text, username) } },
      { returnDocument: 'after' },
    );
    if (!changed) {
      throw new BadRequestException(
        `A checklist can have up to ${MAX_LIST_ITEMS} things on it`,
      );
    }
    return this.store.showChange(changed, 'viewers');
  }

  /** What you added yourself, or anything on a list that you made. */
  async remove(username: string, id: string, item: string) {
    const message = await this.find(username, id);
    await this.members.needVoice(message.room, username);
    const { by } = needItem(message, item);
    if (by !== username) {
      await this.members.needOwnOrRankOver(message, username);
    }
    return this.change(message, { $pull: { 'list.items': { id: item } } });
  }

  private async change(
    { _id }: MessageDocument,
    update: object,
    arrayFilters?: object[],
  ) {
    const changed = await this.messages.findOneAndUpdate(
      { _id, list: { $exists: true } },
      update,
      { returnDocument: 'after', ...(arrayFilters && { arrayFilters }) },
    );
    if (!changed) throw new BadRequestException('This checklist was deleted');
    return this.store.showChange(changed, 'viewers');
  }

  private async find(username: string, id: string) {
    const message = await this.store.find(username, id);
    if (!message.list) {
      throw new BadRequestException('This message is not a checklist');
    }
    return message;
  }
}

function needItem({ list }: MessageDocument, id: string) {
  const item = list!.items.find((one) => one.id === id);
  if (!item)
    throw new BadRequestException('This is not on the checklist any more');
  return item;
}
