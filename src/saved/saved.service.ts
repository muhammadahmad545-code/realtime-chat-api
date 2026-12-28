import {
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Message } from '../chat/chat.schemas';
import { MessageViews } from '../chat/message-views';
import type { WhichMessages } from '../common/mongo';
import { DirectService } from '../direct/direct.service';
import { LiveService } from '../live/live.service';
import { Member, stillHas } from '../rooms/rooms.schemas';
import { Saved } from './saved.schema';

export const MAX_SAVED = 200;

/** Messages people keep for themselves. */
@Injectable()
export class SavedService implements OnModuleInit {
  constructor(
    @InjectModel(Saved.name) private readonly saved: Model<Saved>,
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    private readonly views: MessageViews,
    private readonly direct: DirectService,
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
    const [messages, chat] = await Promise.all([
      this.messages.find({ _id: { $in: open.map((s) => s.messageId) } }),
      this.direct.chatsCalled(
        open.map((s) => s.room),
        username,
      ),
    ]);
    const views = await this.views.present(messages);
    const byId = new Map(views.map((view) => [view._id, view]));
    return open.flatMap(({ messageId, room }) => {
      const message = byId.get(messageId.toString());
      if (!message || message.deleted) return [];
      return { message, room: chat(room) };
    });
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
    const messageId = new Types.ObjectId(id);
    const message = await this.messages.findOne({
      _id: messageId,
      deletedAt: { $exists: false },
    });
    const room = message?.room;
    const member = room && (await this.memberships.findOne({ room, username }));
    if (!member || !stillHas(member, message)) {
      throw new NotFoundException('This message does not exist any more');
    }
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
