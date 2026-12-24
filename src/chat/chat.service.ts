import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { isDuplicateKey } from '../common/mongo';
import { ImagesService } from '../images/images.service';
import { UsersService } from '../users/users.service';
import { Message, MessageDocument, ReadMark, Room } from './chat.schemas';
import { SendMessageDto } from './dto/chat.dto';

const PAGE_SIZE = 50;
const ROOM_LIMIT = 100;
/** Counting stops here; the website shows "99+". */
const UNREAD_LIMIT = 100;

export interface MessageView {
  _id: string;
  room: string;
  sender: string;
  avatar: string | null;
  content: string;
  image: { id: string; width?: number; height?: number } | null;
  clientId: string | null;
  createdAt: string;
}

export interface RoomView {
  name: string;
  lastMessage: MessageView;
  /** Have you read anything here before? Only then are messages counted as unread. */
  opened: boolean;
  unread: number;
}

@Injectable()
export class ChatService implements OnModuleInit {
  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(ReadMark.name) private readonly readMarks: Model<ReadMark>,
    private readonly users: UsersService,
    private readonly images: ImagesService,
  ) {}

  async onModuleInit() {
    await Promise.all([
      this.messages.init(),
      this.rooms.init(),
      this.readMarks.init(),
    ]);
  }

  /** Saves a message. `created` is false when the same message was already saved. */
  async create(
    sender: string,
    dto: SendMessageDto,
  ): Promise<{ message: MessageView; created: boolean }> {
    const content = (dto.content ?? '').trim();
    if (!content && !dto.imageId) {
      throw new BadRequestException('Write a message or add a picture');
    }

    const earlier = await this.findSent(sender, dto.clientId);
    if (earlier) return { message: earlier, created: false };

    if (dto.imageId && !(await this.images.claim(dto.imageId, sender))) {
      throw new BadRequestException('Please add the picture again');
    }

    let saved: MessageDocument;
    try {
      saved = await this.messages.create({
        room: dto.room,
        sender,
        content,
        clientId: dto.clientId,
        image: dto.imageId
          ? {
              id: dto.imageId,
              width: dto.imageWidth,
              height: dto.imageHeight,
            }
          : undefined,
      });
    } catch (error) {
      const twin =
        isDuplicateKey(error) && (await this.findSent(sender, dto.clientId));
      if (twin) return { message: twin, created: false };
      throw error;
    }

    await this.upsert(() =>
      this.rooms.updateOne(
        { name: dto.room },
        { $max: { lastMessageId: saved._id } },
        { upsert: true },
      ),
    );
    const [message] = await this.present([saved]);
    return { message, created: true };
  }

  /** One page of messages, oldest first. */
  async history(room: string, before?: string) {
    const page = await this.messages
      .find({
        room,
        ...(before && { _id: { $lt: new Types.ObjectId(before) } }),
      })
      .sort({ _id: -1 })
      .limit(PAGE_SIZE + 1);
    const hasMore = page.length > PAGE_SIZE;
    const messages = page.slice(0, PAGE_SIZE).reverse();
    return { messages: await this.present(messages), hasMore };
  }

  /** Rooms with messages, the most recently active first. */
  async listRooms(username: string): Promise<RoomView[]> {
    const [rooms, marks] = await Promise.all([
      this.rooms.find().sort({ lastMessageId: -1 }).limit(ROOM_LIMIT),
      this.readMarks.find({ username }),
    ]);
    const readUpTo = new Map(marks.map((mark) => [mark.room, mark.messageId]));
    const last = await this.messages.find({
      _id: { $in: rooms.map((room) => room.lastMessageId) },
    });
    const lastByRoom = new Map(
      (await this.present(last)).map((message) => [message.room, message]),
    );

    const views = await Promise.all(
      rooms.map(async ({ name, lastMessageId }) => {
        const lastMessage = lastByRoom.get(name);
        const mark = readUpTo.get(name);
        const upToDate = !mark || mark.equals(lastMessageId);
        const unread = upToDate
          ? 0
          : await this.messages
              .countDocuments({
                room: name,
                _id: { $gt: mark },
                sender: { $ne: username },
              })
              .limit(UNREAD_LIMIT);
        return lastMessage && { name, lastMessage, opened: !!mark, unread };
      }),
    );
    return views.filter((view) => view !== undefined);
  }

  /** Remembers that someone has read up to a message. False if it is not in the room. */
  async markSeen(username: string, room: string, messageId: string) {
    const _id = new Types.ObjectId(messageId);
    if (!(await this.messages.exists({ _id, room }))) return false;
    // $max: reading an old message never moves the mark back.
    await this.upsert(() =>
      this.readMarks.updateOne(
        { room, username },
        { $max: { messageId: _id } },
        { upsert: true },
      ),
    );
    return true;
  }

  /** Everyone's read position in a room: username to message id. */
  async readersOf(room: string): Promise<Record<string, string>> {
    const marks = await this.readMarks.find({ room });
    return Object.fromEntries(
      marks.map((mark) => [mark.username, mark.messageId.toString()]),
    );
  }

  private async findSent(sender: string, clientId?: string) {
    if (!clientId) return null;
    const found = await this.messages.findOne({ sender, clientId });
    return found && (await this.present([found]))[0];
  }

  /** Two first writes at the same moment can collide once; the second try then updates. */
  private async upsert(write: () => PromiseLike<unknown>) {
    try {
      await write();
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      await write();
    }
  }

  private async present(messages: MessageDocument[]): Promise<MessageView[]> {
    const avatars = await this.users.avatarsOf(messages.map((m) => m.sender));
    return messages.map((message) => ({
      _id: message.id,
      room: message.room,
      sender: message.sender,
      avatar: avatars.get(message.sender) ?? null,
      content: message.content,
      image: message.image
        ? {
            id: message.image.id,
            width: message.image.width,
            height: message.image.height,
          }
        : null,
      clientId: message.clientId ?? null,
      createdAt: message.createdAt.toISOString(),
    }));
  }
}
