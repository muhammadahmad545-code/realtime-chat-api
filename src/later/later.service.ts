import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model, Types } from 'mongoose';
import { ChatService } from '../chat/chat.service';
import { DirectService } from '../direct/direct.service';
import { LiveService } from '../live/live.service';
import { MembersService } from '../rooms/members.service';
import { Room } from '../rooms/rooms.schemas';
import { Later, LaterDocument } from './later.schema';
import { ChangeLaterDto, SendLaterDto } from './later.dto';

const MAX_WAITING = 50;
const MAX_DAYS_AHEAD = 365;
const AT_ONCE = 100;

/** Messages that are sent at a time someone chose. Nobody else can see them until then. */
@Injectable()
export class LaterService implements OnModuleInit {
  private readonly logger = new Logger(LaterService.name);

  constructor(
    @InjectModel(Later.name) private readonly later: Model<Later>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    private readonly chat: ChatService,
    private readonly members: MembersService,
    private readonly direct: DirectService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.later.init();
  }

  async list(username: string) {
    const waiting = await this.later.find({ username }).sort({ sendAt: 1 });
    return this.present(username, waiting);
  }

  async add(username: string, { room, content, sendAt }: SendLaterDto) {
    await this.members.needVoice(room, username);
    const time = inFuture(sendAt);
    if ((await this.later.countDocuments({ username })) >= MAX_WAITING) {
      throw new ConflictException(
        `Up to ${MAX_WAITING} messages can wait to be sent. Delete one first`,
      );
    }
    const saved = await this.later.create({
      username,
      room,
      content,
      sendAt: time,
      clientId: randomUUID(),
    });
    return this.changed(username, saved);
  }

  async change(username: string, id: string, dto: ChangeLaterDto) {
    const sendAt = dto.sendAt && inFuture(dto.sendAt);
    const changed = await this.later.findOneAndUpdate(
      { _id: new Types.ObjectId(id), username },
      {
        $set: {
          ...(dto.content && { content: dto.content }),
          ...(sendAt && { sendAt }),
        },
        // With a new time it is tried again.
        ...(sendAt && { $unset: { problem: 1 } }),
      },
      { returnDocument: 'after' },
    );
    if (!changed) throw new NotFoundException(GONE);
    return this.changed(username, changed);
  }

  async remove(username: string, id: string) {
    const { deletedCount } = await this.later.deleteOne({
      _id: new Types.ObjectId(id),
      username,
    });
    if (!deletedCount) throw new NotFoundException(GONE);
    this.live.toUser(username, 'later');
  }

  async sendNow(username: string, id: string) {
    const item = await this.later.findOne({
      _id: new Types.ObjectId(id),
      username,
    });
    if (!item) throw new NotFoundException(GONE);
    return this.send(item);
  }

  /** Sends everything whose time has come. */
  async sendDue() {
    const due = await this.later
      .find({ sendAt: { $lte: new Date() }, problem: { $exists: false } })
      .sort({ sendAt: 1 })
      .limit(AT_ONCE);
    for (const { _id } of due) {
      // It may have been changed or deleted while the others were sent.
      const item = await this.later.findOne({
        _id,
        sendAt: { $lte: new Date() },
      });
      if (!item) continue;
      try {
        await this.send(item);
      } catch (error) {
        // Too many at once, or the database is away for a moment: next time.
        const status = error instanceof HttpException ? error.getStatus() : 500;
        if (status === 500) this.logger.error(error);
        if (status === 500 || status === tooMany) continue;
        await this.later.updateOne(
          { _id: item._id },
          { $set: { problem: (error as Error).message } },
        );
        this.live.toUser(item.username, 'later', {
          problem: (error as Error).message,
        });
      }
    }
  }

  async forgetRoom(room: string) {
    const people = await this.later.distinct('username', { room });
    await this.later.deleteMany({ room });
    people.forEach((username) => this.live.toUser(username, 'later'));
  }

  async forgetPerson(username: string) {
    await this.later.deleteMany({ username });
  }

  private async send({
    _id,
    username,
    room,
    content,
    clientId,
  }: Later & {
    _id: Types.ObjectId;
  }) {
    const message = await this.chat.send(username, { room, content, clientId });
    await this.later.deleteOne({ _id });
    this.live.toUser(username, 'later');
    return message;
  }

  private async changed(username: string, item: LaterDocument) {
    this.live.toUser(username, 'later');
    return (await this.present(username, [item]))[0];
  }

  private async present(username: string, items: LaterDocument[]) {
    const rooms = await this.rooms.find({
      name: { $in: items.map((item) => item.room) },
    });
    const people = await this.direct.peopleIn(rooms, username);
    return items.map((item) => ({
      _id: item.id,
      room: { name: item.room, person: people.get(item.room) ?? null },
      content: item.content,
      sendAt: item.sendAt.toISOString(),
      problem: item.problem ?? null,
    }));
  }
}

const GONE = 'This message was already sent or deleted';
const tooMany: number = HttpStatus.TOO_MANY_REQUESTS;

function inFuture(text: string): Date {
  const time = new Date(text);
  const wait = time.getTime() - Date.now();
  if (!(wait > 0)) throw new BadRequestException('Choose a time in the future');
  if (wait > MAX_DAYS_AHEAD * 24 * 60 * 60_000) {
    throw new BadRequestException('Choose a time within the next year');
  }
  return time;
}
