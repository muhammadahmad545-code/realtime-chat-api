import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { isDuplicateKey, replaceMine } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { StorageService } from '../common/storage.service';
import { tidy } from '../common/text';
import { UsageService } from '../common/usage.service';
import { DirectService } from '../direct/direct.service';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MembersService, NO_ROOM } from '../rooms/members.service';
import { isDirect, Role, Room, titleOf } from '../rooms/rooms.schemas';
import { StatusesService } from '../statuses/statuses.service';
import { isInPack } from '../stickers/pack';
import { StickersService } from '../stickers/stickers.service';
import { UsersService } from '../users/users.service';
import {
  Bill,
  CallRecord,
  filesIn,
  Message,
  MessageDocument,
  shortText,
  Vote,
} from './chat.schemas';
import { SendMessageDto } from './dto/chat.dto';
import {
  callsEveryone,
  checkContent,
  eventOf,
  filesOf,
  goneAfter,
  locationOf,
  newItem,
} from './message-content';
import { MessageNews } from './message-news';
import { MessageStore } from './message-store';
import { LOOK_MS, MessageView, MessageViews } from './message-views';
import { RemovalService } from './removal.service';

const MAX_PINS = 20;
const MAX_REACTIONS = 300;
const MAX_DIFFERENT_REACTIONS = 20;
/** What a small message really takes in the database, with its indexes. */
const LEAST_BYTES = 1000;

/** Sends messages, and changes them. */
@Injectable()
export class ChatService {
  private readonly sendLimit = new RateLimiter(10, 10_000);
  private readonly everyoneLimit = new RateLimiter(5, 10 * 60_000);

  constructor(
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    private readonly store: MessageStore,
    private readonly views: MessageViews,
    private readonly news: MessageNews,
    private readonly removal: RemovalService,
    private readonly members: MembersService,
    private readonly direct: DirectService,
    private readonly notifications: NotificationsService,
    private readonly users: UsersService,
    private readonly images: ImagesService,
    private readonly stickers: StickersService,
    private readonly statuses: StatusesService,
    private readonly storage: StorageService,
    private readonly usage: UsageService,
    private readonly live: LiveService,
  ) {}

  /** Saves a message and shows it to everyone in the room. */
  async send(
    sender: string,
    dto: SendMessageDto,
    from?: Message,
  ): Promise<MessageView> {
    const { role } = await this.members.needPen(dto.room, sender);
    this.sendLimit.check(
      sender,
      'You are sending messages too quickly. Wait a few seconds.',
    );
    // Not "too many requests": the website tries that again by itself.
    const bytes = LEAST_BYTES + Buffer.byteLength(JSON.stringify(dto)) * 3;
    if (!(await this.usage.add(sender, 'text', bytes))) {
      throw new ForbiddenException(
        'You have sent too many messages today. Please try again tomorrow',
      );
    }
    await this.storage.needRoomForText();
    const { message, created, title } = await this.create(
      sender,
      role,
      dto,
      from,
    );
    if (!created) return message;
    this.showNew(message);
    await this.news.tellPeople(message, title);
    return message;
  }

  /** Writes down a call that is over, where both people see it. */
  async noteCall(caller: string, room: string, call: CallRecord) {
    const chat = await this.rooms.findOne({ name: room });
    if (!chat) return;
    const saved = await this.messages.create({
      room,
      sender: caller,
      call,
      expiresAt: goneAfter(chat),
    });
    const { message, title } = await this.finish(saved);
    this.showNew(message);
    if (call.result === 'missed') await this.news.tellPeople(message, title);
  }

  private showNew(message: MessageView) {
    const { room } = message;
    this.live.toViewers(room, 'message', message);
    this.live.toMembers(room, 'room', { name: room, lastMessage: message });
  }

  /** Sends a copy to another chat. It does not tell who wrote it or where. */
  async forward(
    username: string,
    id: string,
    room: string,
    clientId?: string,
  ): Promise<MessageView> {
    const message = await this.store.find(username, id);
    const { poll, event, list, call, game, bill, once } = message;
    const [kind] = [
      poll && 'A poll',
      event && 'An event',
      list && 'A checklist',
      call && 'A call',
      game && 'A game',
      bill && 'A bill',
      once && 'A one-time picture',
    ].filter(Boolean);
    if (kind) throw new BadRequestException(`${kind} cannot be forwarded`);
    return this.send(username, { room, clientId }, message);
  }

  private async create(
    sender: string,
    role: Role,
    dto: SendMessageDto,
    from?: Message,
  ): Promise<{ message: MessageView; created: boolean; title: string }> {
    const content = from ? from.content : tidy(dto.content ?? '');
    if (!from) checkContent(content, dto);
    const event = from ? undefined : eventOf(dto, sender);
    const earlier = await this.findSent(sender, dto.clientId);
    if (earlier) return { message: earlier, created: false, title: '' };

    // It may have been deleted while they were writing. The answer still counts.
    const quoted =
      dto.replyTo &&
      (await this.messages.exists({
        _id: new Types.ObjectId(dto.replyTo),
        room: dto.room,
        deletedAt: { $exists: false },
      }));
    if (dto.once || dto.game) await this.needPartner(dto, sender);
    const bill = await this.billOf(dto, sender);
    const everyone = !from && callsEveryone(content, dto.room, role);
    if (everyone) {
      this.everyoneLimit.check(
        sender,
        'You have used @everyone too often. Wait a few minutes.',
      );
    }
    const room = await this.rooms.findOne({ name: dto.room });
    // An event stays until it is over, and a bill until everyone has paid.
    const goesAt = room && goneAfter(room, event?.endsAt ?? event?.startsAt);
    if (bill) bill.disappears = !!goesAt;
    // Names in a forwarded text were meant for the people of another chat.
    const mentions = from
      ? undefined
      : bill && !isDirect(dto.room)
        ? // They owe something, so they hear about it like about their name.
          [
            ...new Set([
              ...(bill.payer ? [bill.payer] : []),
              ...bill.shares.map(({ username }) => username),
            ]),
          ].filter((name) => name !== sender)
        : await this.news.mentionsIn(dto.room, content);
    const sticker = from ? from.sticker : dto.sticker;
    if (
      dto.sticker !== undefined &&
      !isInPack(dto.sticker) &&
      !(await this.stickers.has(sender, dto.sticker))
    ) {
      throw new BadRequestException('You no longer have this sticker');
    }
    const contact = dto.contact
      ? (await this.users.byUsername(dto.contact)).username
      : from?.contact;
    const about = dto.statusId
      ? await this.statuses.quote(sender, dto.room, dto.statusId)
      : undefined;
    const files = from
      ? await this.copyFiles(from, sender)
      : { ...filesOf(dto), file: await this.documentOf(dto) };
    const { image, voice, file } = files;
    if (image && !(await this.images.claim(image.id, sender))) {
      throw new BadRequestException('Please add the picture again');
    }
    if (voice && !(await this.images.claim(voice.id, sender, 'audio'))) {
      throw new BadRequestException('Please record the message again');
    }
    if (file && !(await this.images.claim(file.id, sender, 'application'))) {
      throw new BadRequestException('Please add the document again');
    }

    let saved: MessageDocument;
    try {
      saved = await this.messages.create({
        room: dto.room,
        sender,
        content,
        clientId: dto.clientId,
        mentions,
        everyone: everyone || undefined,
        expiresAt: (!bill && goesAt) || undefined,
        replyTo: quoted ? quoted._id : undefined,
        ...files,
        sticker,
        poll: dto.pollOptions && {
          options: dto.pollOptions,
          multiple: !!dto.pollMultiple,
        },
        event,
        list: dto.listItems && {
          items: dto.listItems.map((text) => newItem(text, sender)),
        },
        location: from ? from.location : locationOf(dto),
        contact,
        about,
        game: dto.game && { kind: dto.game, players: [sender] },
        bill,
        once: dto.once ? { opened: false } : undefined,
        forwarded: from ? true : undefined,
      });
    } catch (error) {
      // The copies made for a second try of the same forwarding.
      if (from) await this.images.remove(filesIn(files));
      const twin =
        isDuplicateKey(error) && (await this.findSent(sender, dto.clientId));
      if (twin) return { message: twin, created: false, title: '' };
      throw error;
    }
    return { ...(await this.finish(saved)), created: true };
  }

  /** A game needs someone else, and a one-time picture exactly one. */
  private async needPartner({ room, once }: SendMessageDto, sender: string) {
    if (once && !isDirect(room)) {
      throw new BadRequestException(
        'A one-time picture can only be sent in a chat with one person',
      );
    }
    if (
      isDirect(room) &&
      (await this.direct.otherIn(room, sender)) === sender
    ) {
      throw new BadRequestException('There is nobody else in this chat');
    }
  }

  /** The same for everyone. What cannot be divided is spread over the first few. */
  private async billOf(
    dto: SendMessageDto,
    sender: string,
  ): Promise<Bill | undefined> {
    const { room, billAmount, billCurrency, billPeople } = dto;
    if (!billAmount || !billCurrency || !billPeople) return undefined;
    const payer = dto.billPaidBy ?? sender;
    const members = await this.members.among(room, [
      ...billPeople,
      ...(payer ? [payer] : []),
    ]);
    const there = new Set(members.map((member) => member.username));
    if (payer && !there.has(payer)) {
      throw new BadRequestException(
        'The person who paid is not in this chat any more',
      );
    }
    if (billPeople.some((name) => !there.has(name))) {
      throw new BadRequestException(
        'Someone you chose is not in this chat any more',
      );
    }
    // Someone has to owe something to someone else.
    if (payer ? billPeople.every((n) => n === payer) : billPeople.length < 2) {
      throw new BadRequestException('Choose who else shares the cost');
    }
    const each = Math.floor(billAmount / billPeople.length);
    if (!each)
      throw new BadRequestException('The amount is too small to divide');
    const rest = billAmount % billPeople.length;
    return {
      amount: billAmount,
      currency: billCurrency,
      payer,
      shares: billPeople.map((username, n) => ({
        username,
        amount: each + (n < rest ? 1 : 0),
        paidAt: username === payer ? new Date() : undefined,
      })),
    };
  }

  /** Makes a saved message the newest one of its chat. */
  private async finish(saved: MessageDocument) {
    const { room, sender } = saved;
    const before = await this.rooms.findOneAndUpdate(
      { name: room, closing: { $ne: true } },
      { $max: { lastMessageId: saved._id } },
      { returnDocument: 'before' },
    );
    if (!before) {
      // The room was deleted in this very moment.
      await this.messages.deleteOne({ _id: saved._id });
      await this.removal.removeFiles(saved);
      throw new NotFoundException(NO_ROOM);
    }
    if (isDirect(room)) {
      if (!before.lastMessageId) await this.direct.updateOnline(room, sender);
      // Someone who only calls has not written.
      if (!saved.call) await this.statuses.wrote(sender, room);
    }
    const [message] = await this.views.present([saved]);
    return { message, title: titleOf(before) };
  }

  private async copyFiles({ image, voice, file }: Message, owner: string) {
    return {
      image: image && {
        id: await this.images.copy(image.id, owner),
        width: image.width,
        height: image.height,
      },
      voice: voice && {
        id: await this.images.copy(voice.id, owner),
        seconds: voice.seconds,
      },
      file: file && {
        id: await this.images.copy(file.id, owner),
        name: file.name,
        size: file.size,
      },
    };
  }

  /** What it is called and how big it is, as it was uploaded. */
  private async documentOf({ fileId }: SendMessageDto) {
    if (!fileId) return undefined;
    const { name, size } = await this.images
      .about(fileId)
      .catch(() => ({ name: undefined, size: 0 }));
    if (!name) throw new BadRequestException('Please add the document again');
    return { id: fileId, name, size };
  }

  async edit(username: string, id: string, text: string) {
    const message = await this.store.find(username, id);
    const { role } = await this.members.needPen(message.room, username);
    if (message.sender !== username) {
      throw new ForbiddenException('You can only edit your own messages');
    }
    const { image, file, content: before, forwarded } = message;
    const { poll, event, list, bill, once } = message;
    const isText = !!(before || image || file);
    if (forwarded || poll || event || list || bill || once || !isText) {
      // People already answered this question, or it is not your own text.
      throw new BadRequestException('This message cannot be edited');
    }
    const content = tidy(text);
    if (!content && !image && !file) {
      throw new BadRequestException('A message cannot be empty');
    }
    if (content === before) return this.store.showChange(message, 'members');
    const mentions = await this.news.mentionsIn(message.room, content);
    const everyone = callsEveryone(content, message.room, role);
    // Not when it was deleted in the meantime.
    const changed = await this.store.change(message, {
      $set: {
        content,
        editedAt: new Date(),
        ...(mentions && { mentions }),
        ...(everyone && { everyone }),
      },
      $unset: {
        ...(!mentions && { mentions: 1 }),
        ...(!everyone && { everyone: 1 }),
      },
    });
    await this.notifications.changeText(
      changed._id,
      shortText(changed),
      everyone ? undefined : (mentions ?? []),
    );
    const view = await this.store.showChange(changed, 'members');
    await this.news.tellNewNames(view, message.mentions ?? []);
    return view;
  }

  /**
   * The one-time picture of a message. The other person may ask again for
   * a moment, in case it did not arrive.
   */
  async look(username: string, id: string): Promise<string> {
    const message = await this.store.find(username, id);
    const { once, sender, _id } = message;
    if (!once) throw new BadRequestException('There is no such picture');
    if (sender === username) {
      throw new BadRequestException('Only the other person can open it');
    }
    const now = new Date();
    // In one step, so that two devices cannot both be the first.
    const first = await this.messages.findOneAndUpdate(
      { _id, 'once.opened': false, image: { $exists: true } },
      { $set: { once: { opened: true, openedAt: now } } },
      { returnDocument: 'after' },
    );
    const found = first ?? (await this.messages.findById(_id));
    const since = found?.once?.openedAt?.getTime() ?? 0;
    if (!found?.image || now.getTime() - since > LOOK_MS) {
      throw new BadRequestException(
        'You have already seen this one-time picture. It is deleted.',
      );
    }
    if (first) await this.store.showChange(first, 'viewers');
    return found.image.id;
  }

  async react(username: string, id: string, emoji: string, on: boolean) {
    const message = await this.store.find(username, id);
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
    return this.store.showChange(changed, 'viewers');
  }

  /** These options replace whatever this person chose before. */
  async vote(username: string, id: string, options: number[]) {
    const message = await this.store.find(username, id);
    await this.members.needVoice(message.room, username);
    const { poll } = message;
    if (!poll) throw new BadRequestException('This message is not a poll');
    if (options.some((option) => option >= poll.options.length)) {
      throw new BadRequestException('The poll does not have this answer');
    }
    if (options.length > 1 && !poll.multiple) {
      throw new BadRequestException('Choose one answer');
    }
    const mine: Vote[] = options.map((option) => ({ option, username }));
    const changed = await this.messages.findOneAndUpdate(
      {
        _id: message._id,
        deletedAt: { $exists: false },
        'poll.closedAt': { $exists: false },
      },
      replaceMine('poll.votes', username, mine),
      { returnDocument: 'after', updatePipeline: true },
    );
    if (!changed) throw new BadRequestException('This poll has ended');
    return this.store.showChange(changed, 'viewers');
  }

  async closePoll(username: string, id: string) {
    const message = await this.store.find(username, id);
    await this.members.needOwnOrRankOver(message, username);
    if (!message.poll) {
      throw new BadRequestException('This message is not a poll');
    }
    // Only this one field, so a vote at the same moment is not lost.
    const changed = await this.messages.findOneAndUpdate(
      { _id: message._id, poll: { $exists: true } },
      { $min: { 'poll.closedAt': new Date() } },
      { returnDocument: 'after' },
    );
    return this.store.showChange(changed ?? message, 'viewers');
  }

  async pin(username: string, id: string, pinned: boolean) {
    const message = await this.store.find(username, id);
    await this.members.needToDecide(message.room, username);
    if (pinned && !message.pinnedAt) {
      const pins = await this.messages.countDocuments({
        room: message.room,
        pinnedAt: { $exists: true },
      });
      if (pins >= MAX_PINS) {
        throw new BadRequestException(
          `A chat can have ${MAX_PINS} pinned messages. Unpin one first`,
        );
      }
    }
    const changed = await this.store.change(
      message,
      pinned ? { $set: { pinnedAt: new Date() } } : { $unset: { pinnedAt: 1 } },
    );
    return this.store.showChange(changed, 'viewers');
  }

  private async findSent(sender: string, clientId?: string) {
    if (!clientId) return null;
    const found = await this.messages.findOne({ sender, clientId });
    return found && (await this.views.present([found]))[0];
  }
}
