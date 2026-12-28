import { ConflictException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { messageGone, MessageStore } from '../chat/message-store';
import type { WhichMessages } from '../common/mongo';
import { LiveService } from '../live/live.service';
import { Member } from '../rooms/rooms.schemas';
import { Saved } from './saved.schema';

export const MAX_SAVED = 200;

/** Messages people keep for themselves. */
@Injectable()
export class SavedService implements OnModuleInit {
  constructor(
    @InjectModel(Saved.name) private readonly saved: Model<Saved>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly store: MessageStore,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.saved.init();
  }

  /** Only from chats the person is still in: after leaving, nothing can be read here. */
  async list(username: string) {
    const open = await this.saved
      .find(await this.open(username))
      .sort({ _id: -1 });
    const byId = await this.store.byId(
      open.map((s) => s.messageId),
      username,
    );
    return open.flatMap((s) => byId.get(s.messageId.toString()) ?? []);
  }

  async ids(username: string): Promise<string[]> {
    const saved = await this.saved.find(await this.open(username));
    return saved.map(({ messageId }) => messageId.toString());
  }

  /** After leaving a group its stars wait for the person to come back, but do not count. */
  private async open(username: string) {
    const memberships = await this.memberships.find({ username });
    return { username, room: { $in: memberships.map((m) => m.room) } };
  }

  async add(username: string, id: string) {
    const message = await this.store.readable(username, id);
    if (!message) throw messageGone();
    const { _id: messageId, room } = message;
    const all = await this.saved.countDocuments(await this.open(username));
    if (all >= MAX_SAVED) {
      throw new ConflictException(
        `You can star up to ${MAX_SAVED} messages. Remove some first`,
      );
    }
    await this.saved.updateOne(
      { username, messageId },
      { $setOnInsert: { room } },
      { upsert: true },
    );
    this.live.toUser(username, 'saved', { id, saved: true });
  }

  async remove(username: string, id: string) {
    await this.saved.deleteOne({ username, messageId: new Types.ObjectId(id) });
    this.live.toUser(username, 'saved', { id, saved: false });
  }

  async forgetMessages(ids: Types.ObjectId[]) {
    await this.saved.deleteMany({ messageId: { $in: ids } });
  }

  /** What one person deleted for themselves. */
  async forgetFor(username: string, room: string, messageId: WhichMessages) {
    await this.saved.deleteMany({ username, room, messageId });
  }

  async forgetRoom(room: string) {
    await this.saved.deleteMany({ room });
  }

  async forgetPerson(username: string) {
    await this.saved.deleteMany({ username });
  }
}
