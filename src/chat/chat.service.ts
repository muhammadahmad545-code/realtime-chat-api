import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { containsText, isDuplicateKey } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { DirectService } from '../direct/direct.service';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { mayHandle, MembersService, NO_ROOM } from '../rooms/members.service';
import { isDirect, Member, Report, Room } from '../rooms/rooms.schemas';
import { UsersService } from '../users/users.service';
import { Message, MessageDocument, NOBODY } from './chat.schemas';
import { HistoryDto, SendMessageDto } from './dto/chat.dto';
import { MessageViews, MessageView } from './message-views';

const PAGE_SIZE = 50;
const SEARCH_LIMIT = 40;
const SEARCH_MS = 2000;
const MAX_PINS = 20;
const MAX_REACTIONS = 300;
const MAX_DIFFERENT_REACTIONS = 20;
const MAX_MENTIONS = 20;

/** Names after an @. A dot or dash at the end may belong to the sentence. */
export function namesIn(text: string): string[] {
  const names = new Set<string>();
  for (const [, name] of text.matchAll(
    /(?<![\w@.-])@([A-Za-z0-9_.-]{3,20})/g,
  )) {
    names.add(name);
    names.add(name.replace(/[.-]+$/, ''));
    if (names.size >= MAX_MENTIONS * 2) break;
  }
  return [...names].filter((name) => name.length >= 3);
}

@Injectable()
export class ChatService implements OnModuleInit {
  private readonly sendLimit = new RateLimiter(10, 10_000);
  private readonly changeLimit = new RateLimiter(40, 10_000);

  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    @InjectModel(Report.name) private readonly reports: Model<Report>,
    private readonly views: MessageViews,
    private readonly members: MembersService,
    private readonly direct: DirectService,
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
    private readonly images: ImagesService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await Promise.all([this.messages.init(), this.reports.init()]);
  }

  // ---- Sending ----

  /** Saves a message and shows it to everyone in the room. */
  async send(sender: string, dto: SendMessageDto): Promise<MessageView> {
    await this.members.needVoice(dto.room, sender);
    if (!this.sendLimit.allow(sender)) {
      throw tooFast(
        'You are sending messages too quickly. Wait a few seconds.',
      );
    }
    const { message, created } = await this.create(sender, dto);
    if (!created) return message;

    this.live.toViewers(dto.room, 'message', message);
    this.live.toMembers(dto.room, 'room', {
      name: dto.room,
      lastMessage: message,
    });
    await this.tellPeople(message);
    return message;
  }

  private async create(
    sender: string,
    dto: SendMessageDto,
  ): Promise<{ message: MessageView; created: boolean }> {
    const content = (dto.content ?? '').trim();
    if (!content && !dto.imageId) {
      throw new BadRequestException('Write a message or add a picture');
    }
    const earlier = await this.findSent(sender, dto.clientId);
    if (earlier) return { message: earlier, created: false };

    if (
      dto.replyTo &&
      !(await this.messages.exists({
        _id: new Types.ObjectId(dto.replyTo),
        room: dto.room,
        deletedAt: { $exists: false },
      }))
    ) {
      throw new BadRequestException('The message you are answering is gone');
    }
    const mentions = await this.mentionsIn(dto.room, content);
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
        mentions,
        replyTo: dto.replyTo ? new Types.ObjectId(dto.replyTo) : undefined,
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

    const { matchedCount } = await this.rooms.updateOne(
      { name: dto.room },
      { $max: { lastMessageId: saved._id } },
    );
    if (!matchedCount) {
      // The room was deleted in this very moment.
      await this.messages.deleteOne({ _id: saved._id });
      throw new NotFoundException(NO_ROOM);
    }
    const [message] = await this.views.present([saved]);
    return { message, created: true };
  }

  /** Notifies the people a message is meant for, unless they turned the room off. */
  private async tellPeople(message: MessageView) {
    const { room, sender, mentions, replyTo } = message;
    // Every message there is for the other person already.
    if (isDirect(room)) return;
    const answered = replyTo && replyTo.sender !== NOBODY ? replyTo.sender : '';
    const wanted = [...new Set([...mentions, answered])].filter(
      (name) => name && name !== sender,
    );
    if (!wanted.length) return;
    const listening = await this.memberships.find({
      room,
      username: { $in: wanted },
      notify: { $ne: 'off' },
    });
    const blocked = await this.direct.whoBlocked(sender, wanted);
    const names = listening
      .map((member) => member.username)
      .filter((name) => !blocked.has(name));
    const details = {
      room,
      from: sender,
      messageId: new Types.ObjectId(message._id),
      text: message.content || 'Sent a picture',
    };
    await this.notifications.add(
      names.filter((name) => mentions.includes(name)),
      { ...details, type: 'mention' },
    );
    await this.notifications.add(
      names.filter((name) => !mentions.includes(name)),
      { ...details, type: 'reply' },
    );
  }

  // ---- Changing messages ----

  async edit(username: string, id: string, text: string) {
    const message = await this.find(username, id);
    await this.members.needVoice(message.room, username);
    if (message.sender !== username) {
      throw new ForbiddenException('You can only edit your own messages');
    }
    const content = text.trim();
    if (!content && !message.image) {
      throw new BadRequestException('A message cannot be empty');
    }
    if (content !== message.content) {
      message.content = content;
      message.mentions = await this.mentionsIn(message.room, content);
      message.editedAt = new Date();
      await message.save();
    }
    return this.showChange(message, 'members');
  }

  /** Your own messages, or for admins those of people with a lower role. */
  async remove(username: string, id: string) {
    const message = await this.find(username, id);
    if (message.sender !== username) {
      await this.members.needRankOver(message.room, username, message.sender);
    }
    const { image } = message;
    message.set({
      content: '',
      deletedAt: new Date(),
      image: undefined,
      reactions: undefined,
      mentions: undefined,
      replyTo: undefined,
      pinnedAt: undefined,
    });
    await message.save();
    if (image) await this.images.remove([image.id]);
    await this.notifications.forgetMessage(message._id);
    return this.showChange(message, 'members');
  }

  async react(username: string, id: string, emoji: string, on: boolean) {
    const message = await this.find(username, id);
    await this.members.needVoice(message.room, username);
    const used = new Set(message.reactions?.map((r) => r.emoji));
    if (on && !used.has(emoji) && used.size >= MAX_DIFFERENT_REACTIONS) {
      throw new BadRequestException('This message has enough reactions');
    }
    const reaction = { emoji, username };
    const changed = await this.messages.findOneAndUpdate(
      {
        _id: message._id,
        deletedAt: { $exists: false },
        ...(on && { [`reactions.${MAX_REACTIONS - 1}`]: { $exists: false } }),
      },
      on
        ? { $addToSet: { reactions: reaction } }
        : { $pull: { reactions: reaction } },
      { returnDocument: 'after' },
    );
    if (!changed) {
      throw new BadRequestException('This message has enough reactions');
    }
    return this.showChange(changed, 'viewers');
  }

  async pin(username: string, id: string, pinned: boolean) {
    const message = await this.find(username, id);
    await this.members.need(
      message.room,
      username,
      isDirect(message.room) ? 'member' : 'admin',
    );
    if (pinned && !message.pinnedAt) {
      const pins = await this.messages.countDocuments({
        room: message.room,
        pinnedAt: { $exists: true },
      });
      if (pins >= MAX_PINS) {
        throw new BadRequestException(
          `A room can have ${MAX_PINS} pinned messages. Unpin one first`,
        );
      }
    }
    message.pinnedAt = pinned ? new Date() : undefined;
    await message.save();
    return this.showChange(message, 'viewers');
  }

  /** Shows a message to the people who run the room. */
  async report(username: string, id: string, reason = '') {
    const message = await this.find(username, id);
    if (isDirect(message.room)) {
      throw new BadRequestException(
        'Nobody runs this conversation. You can block this person instead',
      );
    }
    if (message.sender === username) {
      throw new BadRequestException('You can delete your own message instead');
    }
    try {
      await this.reports.create({
        room: message.room,
        messageId: message._id,
        from: username,
        author: message.sender,
        text: message.content || (message.image ? 'A picture' : ''),
        reason,
      });
    } catch (error) {
      if (isDuplicateKey(error)) return;
      throw error;
    }
    const staff = await this.members.staffOf(message.room);
    const report = { author: message.sender, from: username };
    const said = message.content || 'A picture';
    await this.notifications.add(
      staff.filter(
        (name) => name !== username && mayHandle(name, report, staff),
      ),
      {
        type: 'report',
        room: message.room,
        from: username,
        messageId: message._id,
        text: reason ? `${reason}: “${said}”` : `“${said}”`,
      },
    );
    staff.forEach((name) =>
      this.live.toUser(name, 'reports', { name: message.room }),
    );
  }

  // ---- Reading ----

  /** One page of messages, oldest first. */
  async history(
    username: string,
    room: string,
    { before, after, around }: HistoryDto = {},
  ) {
    await this.members.need(room, username);
    if (around) {
      const [older, newer] = await Promise.all([
        this.page(room, 'older', around, PAGE_SIZE / 2),
        this.page(room, 'newer', around, PAGE_SIZE / 2, true),
      ]);
      return {
        messages: await this.views.present([...older.found, ...newer.found]),
        hasMore: older.more,
        hasNewer: newer.more,
      };
    }
    const { found, more } = after
      ? await this.page(room, 'newer', after, PAGE_SIZE)
      : await this.page(room, 'older', before, PAGE_SIZE);
    return {
      messages: await this.views.present(found),
      hasMore: after ? true : more,
      hasNewer: after ? more : !!before,
    };
  }

  private async page(
    room: string,
    direction: 'older' | 'newer',
    from: string | undefined,
    size: number,
    included = false,
  ) {
    const older = direction === 'older';
    const compare = older ? '$lt' : included ? '$gte' : '$gt';
    const found = await this.messages
      .find({
        room,
        ...(from && { _id: { [compare]: new Types.ObjectId(from) } }),
      })
      .sort({ _id: older ? -1 : 1 })
      .limit(size + 1);
    const more = found.length > size;
    const page = found.slice(0, size);
    return { found: older ? page.reverse() : page, more };
  }

  async pins(username: string, room: string) {
    await this.members.need(room, username);
    return this.views.present(
      await this.messages
        .find({ room, pinnedAt: { $exists: true } })
        .sort({ pinnedAt: -1 }),
    );
  }

  /** The newest messages that contain the text. */
  async search(username: string, room: string, text: string) {
    await this.members.need(room, username);
    const found = await this.messages
      .find({ room, content: containsText(text) })
      .sort({ _id: -1 })
      .limit(SEARCH_LIMIT)
      .maxTimeMS(SEARCH_MS);
    return this.views.present(found);
  }

  // ---- Read marks ----

  /** Remembers that someone has read up to a message. False if it is not in the room. */
  async markSeen(username: string, room: string, messageId: string) {
    const _id = new Types.ObjectId(messageId);
    if (!(await this.messages.exists({ _id, room }))) return false;
    // $max: reading an old message never moves the mark back.
    const { matchedCount } = await this.memberships.updateOne(
      { room, username },
      { $max: { readUpTo: _id } },
    );
    if (!matchedCount) return false;
    await this.notifications.readUpTo(username, room, _id);
    return true;
  }

  /** Everyone's read position in a room: username to message id. */
  async readersOf(room: string): Promise<Record<string, string>> {
    const members = await this.memberships.find({
      room,
      readUpTo: { $exists: true },
    });
    return Object.fromEntries(
      members.map((member) => [member.username, member.readUpTo!.toString()]),
    );
  }

  // ---- Clean-up ----

  /** The conversation stays readable, but nothing in it points to the person any more. */
  async forgetPerson(username: string) {
    await this.messages.updateMany(
      { sender: username },
      { $set: { sender: NOBODY }, $unset: { clientId: 1 } },
    );
    await this.messages.updateMany(
      { 'reactions.username': username },
      { $pull: { reactions: { username } } },
    );
    await this.messages.updateMany(
      { mentions: username },
      { $pull: { mentions: username } },
    );
    await this.reports.deleteMany({
      $or: [{ from: username }, { author: username }],
    });
  }

  // ---- Helpers ----

  /** A message in a room this person is in. The same answer for every other case. */
  private async find(username: string, id: string): Promise<MessageDocument> {
    if (!this.changeLimit.allow(username)) {
      throw tooFast('You are doing this too quickly. Wait a few seconds.');
    }
    const message = await this.messages.findOne({
      _id: new Types.ObjectId(id),
      deletedAt: { $exists: false },
    });
    const member =
      message &&
      (await this.memberships.exists({ room: message.room, username }));
    if (!message || !member) {
      throw new NotFoundException('This message does not exist any more');
    }
    return message;
  }

  private async showChange(
    message: MessageDocument,
    to: 'members' | 'viewers',
  ) {
    const [view] = await this.views.present([message]);
    // Room lists show the last message, so they must hear about new text too.
    if (to === 'members') {
      this.live.toMembers(message.room, 'message:update', view);
    } else this.live.toViewers(message.room, 'message:update', view);
    return view;
  }

  private async mentionsIn(room: string, content: string) {
    const members = await this.members.among(room, namesIn(content));
    const names = members.map((member) => member.username);
    return names.length ? names.slice(0, MAX_MENTIONS) : undefined;
  }

  private async findSent(sender: string, clientId?: string) {
    if (!clientId) return null;
    const found = await this.messages.findOne({ sender, clientId });
    return found && (await this.views.present([found]))[0];
  }
}

const tooFast = (text: string) =>
  new HttpException(text, HttpStatus.TOO_MANY_REQUESTS);
