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
import { DirectService } from '../direct/direct.service';
import { LiveService } from '../live/live.service';
import { Member, Room } from '../rooms/rooms.schemas';
import { Saved } from './saved.schema';

export const MAX_SAVED = 200;

/** Messages people keep for themselves. */
@Injectable()
export class SavedService implements OnModuleInit {
  constructor(
    @InjectModel(Saved.name) private readonly saved: Model<Saved>,
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    private readonly views: MessageViews,
    private readonly direct: DirectService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.saved.init();
  }

  /** Only from chats the person is still in: after leaving, nothing can be read here. */
  async list(username: string) {
    const [saved, memberships] = await Promise.all([
      this.saved.find({ username }).sort({ _id: -1 }),
      this.memberships.find({ username }),
    ]);
    const mine = new Set(memberships.map((member) => member.room));
    const open = saved.filter(({ room }) => mine.has(room));
    const [messages, rooms] = await Promise.all([
      this.messages.find({ _id: { $in: open.map((s) => s.messageId) } }),
      this.rooms.find({ name: { $in: open.map((s) => s.room) } }),
    ]);
    const [views, people] = await Promise.all([
      this.views.present(messages),
      this.direct.peopleIn(rooms, username),
    ]);
    const byId = new Map(views.map((view) => [view._id, view]));
    return open.flatMap(({ messageId, room }) => {
      const message = byId.get(messageId.toString());
      if (!message || message.deleted) return [];
      return {
        message,
        room: { name: room, person: people.get(room) ?? null },
      };
    });
  }

  async ids(username: string): Promise<string[]> {
    const saved = await this.saved.find({ username });
    return saved.map(({ messageId }) => messageId.toString());
  }

  async add(username: string, id: string) {
    const messageId = new Types.ObjectId(id);
    const message = await this.messages.findOne({
      _id: messageId,
      deletedAt: { $exists: false },
    });
    const room = message?.room;
    if (!room || !(await this.memberships.exists({ room, username }))) {
      throw new NotFoundException('This message does not exist any more');
    }
    if ((await this.saved.countDocuments({ username })) >= MAX_SAVED) {
      throw new ConflictException(
        `You can save up to ${MAX_SAVED} messages. Remove some first`,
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

  async forgetRoom(room: string) {
    await this.saved.deleteMany({ room });
  }

  async forgetPerson(username: string) {
    await this.saved.deleteMany({ username });
  }
}
