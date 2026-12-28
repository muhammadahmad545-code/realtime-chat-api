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
import { randomUUID } from 'crypto';
import { Model, QueryFilter, Types } from 'mongoose';
import { containsText, isDuplicateKey, searching } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { StorageService } from '../common/storage.service';
import { UsageService } from '../common/usage.service';
import { tidy } from '../common/text';
import { DirectService } from '../direct/direct.service';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import {
  linkTo,
  NotificationsService,
} from '../notifications/notifications.service';
import { mayHandle, MembersService, NO_ROOM } from '../rooms/members.service';
import {
  isDirect,
  Member,
  readableBy,
  Report,
  Role,
  Room,
  stillHas,
  titleOf,
} from '../rooms/rooms.schemas';
import { SavedService } from '../saved/saved.service';
import { NOBODY, UsersService } from '../users/users.service';
import { PushService } from '../push/push.service';
import { CANCELLED, EventNews } from '../events/event-news';
import { RemindersService } from '../reminders/reminders.service';
import { inFuture } from '../common/time';
import {
  Bill,
  CallRecord,
  ChatEvent,
  filesIn,
  ListItem,
  Location,
  Message,
  MessageDocument,
  shortText,
  Vote,
  whatItSays,
} from './chat.schemas';
import { HistoryDto, SendMessageDto, Shared } from './dto/chat.dto';
import { LOOK_MS, MessageViews, MessageView } from './message-views';
import { isInPack } from '../stickers/pack';
import { StatusesService } from '../statuses/statuses.service';
import { StickersService } from '../stickers/stickers.service';

const PAGE_SIZE = 50;
const SEARCH_LIMIT = 40;
const SEARCH_MS = 2000;
const MAX_PINS = 20;
const MAX_REACTIONS = 300;
const MAX_DIFFERENT_REACTIONS = 20;
const MAX_MENTIONS = 20;
const SHARED_PAGE = 30;
const AT_ONCE = 200;
const HOUR_MS = 60 * 60_000;
/** What a small message really takes in the database, with its indexes. */
const LEAST_BYTES = 1000;
/** Longer pages are cut here, so that one answer never fills the memory. */
const MAX_PAGE_LENGTH = 300_000;
const REMIND_BEFORE_MS = 30 * 60_000;
const UNPAID = { paidAt: { $exists: false } };
const EVERYONE = /(?<![\w@.-])@everyone(?![\w-])/i;
/** What to look for in each part of the shared things of a chat. */
const SHARED_FILTER: Record<Shared, object> = {
  pictures: { image: { $exists: true }, once: { $exists: false } },
  files: { file: { $exists: true } },
  recordings: { voice: { $exists: true } },
  links: { content: /https?:\/\/[^\s<>"]/i },
};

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
  private readonly reportLimit = new RateLimiter(10, 10 * 60_000);
  private readonly changeLimit = new RateLimiter(40, 10_000);
  private readonly everyoneLimit = new RateLimiter(5, 10 * 60_000);
  /** By message: what is being told about it right now. */
  private readonly showing = new Map<string, Promise<unknown>>();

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
    private readonly stickers: StickersService,
    private readonly saved: SavedService,
    private readonly reminders: RemindersService,
    private readonly eventNews: EventNews,
    private readonly statuses: StatusesService,
    private readonly push: PushService,
    private readonly storage: StorageService,
    private readonly usage: UsageService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await Promise.all([this.messages.init(), this.reports.init()]);
  }

  // ---- Sending ----

  /** Saves a message and shows it to everyone in the room. */
  async send(
    sender: string,
    dto: SendMessageDto,
    from?: Message,
  ): Promise<MessageView> {
    const { role } = await this.members.needPen(dto.room, sender);
    if (!this.sendLimit.allow(sender)) {
      throw tooFast(
        'You are sending messages too quickly. Wait a few seconds.',
      );
    }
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
    await this.tellPeople(message, title);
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
    if (call.result === 'missed') await this.tellPeople(message, title);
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
    const message = await this.find(username, id);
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
    if (everyone && !this.everyoneLimit.allow(sender)) {
      throw tooFast('You have used @everyone too often. Wait a few minutes.');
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
        : await this.mentionsIn(dto.room, content);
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
      await this.removeFiles(saved);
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

  private async removeFiles(
    ...messages: Pick<Message, 'image' | 'voice' | 'file' | 'sticker'>[]
  ) {
    await this.images.remove(filesIn(...messages));
    await this.stickers.release(messages.map((message) => message.sticker));
  }

  /** Notifies the people a message is meant for, unless they turned the chat off. */
  private async tellPeople(message: MessageView, title: string) {
    const { room, sender, mentions, everyone, replyTo } = message;
    const answered = replyTo && replyTo.sender !== NOBODY ? replyTo.sender : '';
    const wanted = [...new Set([...mentions, answered])].filter(
      (name) => name && name !== sender,
    );
    const listening = await this.memberships.find({
      room,
      username: { $ne: sender },
      ...(everyone
        ? { notify: { $ne: 'off' } }
        : {
            $or: [{ notify: 'all', archived: { $ne: true } }, called(wanted)],
          }),
    });
    const blocked = await this.direct.whoBlocked(
      sender,
      listening.map((member) => member.username),
    );
    const all = listening
      .map((member) => member.username)
      .filter((name) => !blocked.has(name));
    this.push.tell(all, {
      title: isDirect(room) ? message.name : `${message.name} in ${title}`,
      body: shortText(message),
      tag: `chat:${room}`,
      url: linkTo(room, message._id),
    });
    // Every message there is for the other person already.
    if (isDirect(room)) return;
    const names = everyone ? all : all.filter((name) => wanted.includes(name));
    await this.notify(message, names);
  }

  /** On their activity page: someone wrote their name or answered them. */
  private async notify(message: MessageView, names: string[]) {
    const { room, sender, mentions, everyone } = message;
    const isCalled = (name: string) => everyone || mentions.includes(name);
    const details = {
      room,
      from: sender,
      messageId: new Types.ObjectId(message._id),
      text: shortText(message),
    };
    await this.notifications.add(names.filter(isCalled), {
      ...details,
      type: 'mention',
    });
    await this.notifications.add(
      names.filter((name) => !isCalled(name)),
      { ...details, type: 'reply' },
    );
  }

  // ---- Changing messages ----

  async edit(username: string, id: string, text: string) {
    const message = await this.find(username, id);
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
    if (content === before) return this.showChange(message, 'members');
    const mentions = await this.mentionsIn(message.room, content);
    const everyone = callsEveryone(content, message.room, role);
    // Not when it was deleted in the meantime.
    const changed = await this.change(message, {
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
    const view = await this.showChange(changed, 'members');
    await this.tellNewNames(view, message.mentions ?? []);
    return view;
  }

  /** A name that was only written when the message was changed. */
  private async tellNewNames(message: MessageView, before: string[]) {
    const { room, sender, mentions } = message;
    const names = mentions.filter(
      (name) => name !== sender && !before.includes(name),
    );
    if (!names.length || isDirect(room)) return;
    const [listening, blocked] = await Promise.all([
      this.memberships.find({ room, ...called(names) }),
      this.direct.whoBlocked(sender, names),
    ]);
    await this.notify(
      message,
      listening
        .map(({ username }) => username)
        .filter((name) => !blocked.has(name)),
    );
  }

  /** Your own messages, or for admins those of people with a lower role. */
  async remove(username: string, id: string) {
    // Also after an admin deleted the chat for themselves: it may have been reported.
    const message = await this.find(username, id, true);
    if (message.sender !== username) {
      await this.members.needRankOver(message.room, username, message.sender);
    }
    const { event, content, image, voice, file, sticker } = message;
    const isComing = event && event.startsAt > new Date();
    message.set({
      content: '',
      deletedAt: new Date(),
      image: undefined,
      voice: undefined,
      file: undefined,
      sticker: undefined,
      poll: undefined,
      event: undefined,
      list: undefined,
      location: undefined,
      contact: undefined,
      call: undefined,
      about: undefined,
      game: undefined,
      bill: undefined,
      once: undefined,
      forwarded: undefined,
      reactions: undefined,
      mentions: undefined,
      everyone: undefined,
      replyTo: undefined,
      pinnedAt: undefined,
    });
    await message.save();
    await this.removeFiles({ image, voice, file, sticker });
    // Whoever wanted to come has to know, also when it was cancelled before.
    await this.notifications.forgetMessages(
      [message._id],
      !!isComing && !!event.cancelledAt,
    );
    if (isComing && !event.cancelledAt) {
      const { _id, room, sender } = message;
      await this.eventNews.tell(
        { _id, room, sender, content, event },
        username,
        CANCELLED,
      );
    }
    await this.saved.forgetMessages([message._id]);
    await this.reminders.forgetMessages([message._id]);
    return this.showChange(message, 'members');
  }

  /** Takes any message away for one person. The others notice nothing. */
  async hide(username: string, id: string) {
    const message = await this.find(username, id, true);
    const { _id, room } = message;
    const changed = await this.messages.findOneAndUpdate(
      { _id },
      { $addToSet: { hiddenFor: username } },
      { returnDocument: 'after' },
    );
    await Promise.all([
      this.notifications.forgetFor(username, room, _id),
      this.saved.forgetFor(username, room, _id),
      this.reminders.forgetFor(username, room, _id),
    ]);
    this.live.toUser(username, 'messages:gone', { room, ids: [id] });
    if (!isDirect(room) || !changed) return;
    const members = await this.memberships.find({ room });
    // What nobody has any more is of no use.
    if (members.every((member) => !stillHas(member, changed))) {
      await this.takeAway({ _id });
    }
  }

  /**
   * The one-time picture of a message. The other person may ask again for
   * a moment, in case it did not arrive.
   */
  async look(username: string, id: string): Promise<string> {
    const message = await this.find(username, id);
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
    if (first) await this.showChange(first, 'viewers');
    return found.image.id;
  }

  /** In a chat where messages disappear, a bill only does after everyone has paid. */
  async keepWhileOpen(message: MessageDocument) {
    const { _id, room, bill } = message;
    const chat = await this.rooms.findOne({ name: room });
    const isOpen = { 'bill.shares': { $elemMatch: UNPAID } };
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

  /** Pictures that were looked at are deleted for good. */
  async removeOpened() {
    const over = await this.messages
      .find({
        'once.openedAt': { $lte: new Date(Date.now() - LOOK_MS) },
        image: { $exists: true },
      })
      .limit(AT_ONCE);
    if (!over.length) return;
    await this.messages.updateMany(
      { _id: { $in: over.map((message) => message._id) } },
      { $unset: { image: 1, 'once.openedAt': 1 } },
    );
    await this.images.remove(filesIn(...over));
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

  /** These options replace whatever this person chose before. */
  async vote(username: string, id: string, options: number[]) {
    const message = await this.find(username, id);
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
    // In one step, so two quick clicks can never leave two votes.
    const changed = await this.messages.findOneAndUpdate(
      {
        _id: message._id,
        deletedAt: { $exists: false },
        'poll.closedAt': { $exists: false },
      },
      [
        {
          $set: {
            'poll.votes': {
              $concatArrays: [
                {
                  $filter: {
                    input: '$poll.votes',
                    cond: { $ne: ['$$this.username', { $literal: username }] },
                  },
                },
                { $literal: mine },
              ],
            },
          },
        },
      ],
      { returnDocument: 'after', updatePipeline: true },
    );
    if (!changed) throw new BadRequestException('This poll has ended');
    return this.showChange(changed, 'viewers');
  }

  async closePoll(username: string, id: string) {
    const message = await this.find(username, id);
    if (message.sender !== username) {
      await this.members.needRankOver(message.room, username, message.sender);
    }
    if (!message.poll) {
      throw new BadRequestException('This message is not a poll');
    }
    // Only this one field, so a vote at the same moment is not lost.
    const changed = await this.messages.findOneAndUpdate(
      { _id: message._id, poll: { $exists: true } },
      { $min: { 'poll.closedAt': new Date() } },
      { returnDocument: 'after' },
    );
    return this.showChange(changed ?? message, 'viewers');
  }

  async pin(username: string, id: string, pinned: boolean) {
    const message = await this.find(username, id);
    if (isDirect(message.room)) {
      await this.members.needVoice(message.room, username);
    } else await this.members.need(message.room, username, 'admin');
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
    const changed = await this.change(
      message,
      pinned ? { $set: { pinnedAt: new Date() } } : { $unset: { pinnedAt: 1 } },
    );
    return this.showChange(changed, 'viewers');
  }

  /** Shows a message to the people who run the room. */
  async report(username: string, id: string, reason = '') {
    const message = await this.find(username, id);
    if (isDirect(message.room)) {
      throw new BadRequestException(
        'This chat has no admins. You can block this person instead',
      );
    }
    if (message.sender === username) {
      throw new BadRequestException('You can delete your own message instead');
    }
    if (!this.reportLimit.allow(username)) {
      throw tooFast('You are reporting many messages. Wait a few minutes.');
    }
    try {
      await this.reports.create({
        room: message.room,
        messageId: message._id,
        from: username,
        author: message.sender,
        text: whatItSays(message),
        reason,
      });
    } catch (error) {
      if (isDuplicateKey(error)) return;
      throw error;
    }
    const staff = await this.members.staffOf(message.room);
    const report = { author: message.sender, from: username };
    const said = whatItSays(message);
    // Not the person it is about: even that there is a report is for the others only.
    const helpers = staff.filter((name) => mayHandle(name, report, staff));
    await this.notifications.add(
      helpers.filter((name) => name !== username),
      {
        type: 'report',
        room: message.room,
        from: username,
        messageId: message._id,
        text: reason ? `${reason}: “${said}”` : `“${said}”`,
      },
      {
        title: `Reported in ${await this.direct.titleOf(message.room)}`,
        body: said,
      },
    );
    helpers.forEach((name) =>
      this.live.toUser(name, 'reports', { name: message.room }),
    );
  }

  // ---- Reading ----

  /** One page of messages, oldest first. */
  async history(
    username: string,
    room: string,
    { before, after, around, limit = PAGE_SIZE }: HistoryDto = {},
  ) {
    const me = await this.members.need(room, username);
    if (around) {
      const [older, newer] = await Promise.all([
        this.page(me, 'older', around, Math.ceil(limit / 2)),
        this.page(me, 'newer', around, Math.ceil(limit / 2), true),
      ]);
      return {
        messages: await this.views.present([...older.found, ...newer.found]),
        hasMore: older.more,
        hasNewer: newer.more,
      };
    }
    const { found, more } = after
      ? await this.page(me, 'newer', after, limit)
      : await this.page(me, 'older', before, limit);
    return {
      messages: await this.views.present(found),
      hasMore: after ? true : more,
      hasNewer: after ? more : !!before,
    };
  }

  private async page(
    me: Member,
    direction: 'older' | 'newer',
    from: string | undefined,
    size: number,
    included = false,
  ) {
    const older = direction === 'older';
    const compare = older ? '$lt' : included ? '$gte' : '$gt';
    const found = await this.messages
      .find({
        $and: [
          readableBy([me]),
          from ? { _id: { [compare]: new Types.ObjectId(from) } } : {},
        ],
      })
      .sort({ _id: older ? -1 : 1 })
      .limit(size + 1);
    let length = 0;
    const fits = found.findIndex(
      (message, i) =>
        i > 0 && (length += JSON.stringify(message).length) > MAX_PAGE_LENGTH,
    );
    const page = found.slice(0, fits < 0 ? size : Math.min(fits, size));
    const more = found.length > page.length;
    return { found: older ? page.reverse() : page, more };
  }

  async pins(username: string, room: string) {
    const me = await this.members.need(room, username);
    return this.views.present(
      await this.messages
        .find({ ...readableBy([me]), pinnedAt: { $exists: true } })
        .sort({ pinnedAt: -1 }),
    );
  }

  /** The newest messages that contain the text. */
  async search(username: string, room: string, text: string) {
    const me = await this.members.need(room, username);
    const found = await searching(
      this.messages
        .find({ $and: [readableBy([me]), says(text)] })
        .sort({ _id: -1 })
        .limit(SEARCH_LIMIT)
        .maxTimeMS(SEARCH_MS),
    );
    return this.views.present(found);
  }

  /** The same in all rooms and conversations this person is in. */
  async searchAll(username: string, text: string) {
    const mine = await this.memberships.find({ username });
    const found = await searching(
      this.messages
        .find({ $and: [readableBy(mine), says(text)] })
        .sort({ _id: -1 })
        .limit(SEARCH_LIMIT)
        .maxTimeMS(SEARCH_MS),
    );
    const [messages, chat] = await Promise.all([
      this.views.present(found),
      this.direct.chatsCalled(
        found.map((message) => message.room),
        username,
      ),
    ]);
    return messages.map((message) => ({ message, room: chat(message.room) }));
  }

  /** Pictures, recordings or links that were sent in a room, newest first. */
  async shared(username: string, room: string, kind: Shared, before?: string) {
    const me = await this.members.need(room, username);
    const found = await searching(
      this.messages
        .find({
          $and: [
            readableBy([me]),
            SHARED_FILTER[kind],
            before ? { _id: { $lt: new Types.ObjectId(before) } } : {},
          ],
          deletedAt: { $exists: false },
        })
        .sort({ _id: -1 })
        .limit(SHARED_PAGE + 1)
        .maxTimeMS(SEARCH_MS),
    );
    return {
      messages: await this.views.present(found.slice(0, SHARED_PAGE)),
      hasMore: found.length > SHARED_PAGE,
    };
  }

  // ---- Read marks ----

  /** Remembers that someone has read up to a message. False if it is not in the room. */
  async markSeen(username: string, room: string, messageId: string) {
    const _id = new Types.ObjectId(messageId);
    if (!(await this.messages.exists({ _id, room }))) return false;
    // $max: reading an old message never moves the mark back.
    const { matchedCount } = await this.memberships.updateOne(
      { room, username },
      { $max: { readUpTo: _id }, $unset: { markedUnread: 1 } },
    );
    if (!matchedCount) return false;
    await this.notifications.readUpTo(username, room, _id);
    if (!(await this.users.hides('reading', username))) {
      this.live.showSeen(room, { room, username, messageId });
    }
    // Clears the unread count on their other devices.
    this.live.toUser(username, 'read', { room });
    return true;
  }

  /** Marks everything in a room as read, without opening it. */
  async readAll(username: string, room: string) {
    await this.members.need(room, username);
    const last = await this.messages.findOne({ room }).sort({ _id: -1 });
    if (last) {
      await this.markSeen(username, room, last.id);
      return;
    }
    await this.memberships.updateOne(
      { room, username },
      { $unset: { markedUnread: 1 } },
    );
    this.live.toUser(username, 'read', { room });
  }

  /** A reminder for later. The others still see that you have read the messages. */
  async markUnread(username: string, room: string) {
    await this.members.need(room, username);
    await this.memberships.updateOne(
      { room, username },
      { $set: { markedUnread: true } },
    );
    this.live.toUser(username, 'rooms');
  }

  /**
   * Everyone's read position in a room: username to message id. Without those who do not
   * show it, and nobody else's for someone who does not.
   */
  async readersOf(room: string, me: string): Promise<Record<string, string>> {
    const members = await this.memberships.find({
      room,
      readUpTo: { $exists: true },
    });
    const hiding = await this.users.hiding('reading', [
      me,
      ...members.map((member) => member.username),
    ]);
    const shown = members.filter(
      ({ username }) =>
        username === me || !(hiding.has(username) || hiding.has(me)),
    );
    return Object.fromEntries(
      shown.map((member) => [member.username, member.readUpTo!.toString()]),
    );
  }

  // ---- Clean-up ----

  /**
   * Deletes a chat for one person: it leaves their list, and what was written so far is
   * gone for them. The others keep everything. They stay in a group, and the chat comes
   * back with the next message.
   */
  async clear(username: string, room: string) {
    await this.members.need(room, username);
    const chat = await this.rooms.findOne({ name: room });
    if (!chat) throw new NotFoundException(NO_ROOM);
    const upTo = chat.lastMessageId ?? chat._id;
    await this.memberships.updateOne(
      { room, username },
      {
        $max: { clearedUpTo: upTo, hiddenUpTo: upTo },
        $unset: {
          top: 1,
          favourite: 1,
          archived: 1,
          markedUnread: 1,
          lists: 1,
        },
      },
    );
    await Promise.all([
      this.notifications.forgetFor(username, room, { $lte: upTo }),
      this.saved.forgetFor(username, room, { $lte: upTo }),
      this.reminders.forgetFor(username, room, { $lte: upTo }),
    ]);
    this.live.toUser(username, 'messages:gone', {
      room,
      ids: [],
      upTo: upTo.toString(),
    });
    if (isDirect(room)) await this.eraseForBoth(room);
  }

  /** What both people have deleted is of no use to anyone. */
  private async eraseForBoth(room: string) {
    const members = await this.memberships.find({ room });
    const marks = members.map((member) => member.clearedUpTo?.toString());
    if (marks.some((mark) => !mark)) return;
    const oldest = new Types.ObjectId(marks.sort()[0]);
    const filter = { room, _id: { $lte: oldest } };
    while ((await this.takeAway(filter)).length === AT_ONCE);
  }

  /** Really deletes some messages, with their files and everywhere they show. */
  private async takeAway(filter: QueryFilter<Message>) {
    const over = await this.messages.find(filter).limit(AT_ONCE);
    if (!over.length) return over;
    const ids = over.map((message) => message._id);
    // First the message: if this stops halfway, nothing points to a missing file.
    await this.messages.deleteMany({ _id: { $in: ids } });
    await Promise.all([
      this.removeFiles(...over),
      this.notifications.forgetMessages(ids),
      this.saved.forgetMessages(ids),
      this.reminders.forgetMessages(ids),
    ]);
    return over;
  }

  /** Takes messages away whose time is over, with their files and everywhere they show. */
  async removeExpired() {
    for (;;) {
      const over = await this.takeAway({ expiresAt: { $lte: new Date() } });
      const byRoom = new Map<string, string[]>();
      for (const { room, id } of over) {
        byRoom.set(room, [...(byRoom.get(room) ?? []), id]);
      }
      for (const [room, gone] of byRoom) {
        this.live.toMembers(room, 'messages:gone', { room, ids: gone });
      }
      if (over.length < AT_ONCE) return;
    }
  }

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
    // Someone else may take the name later.
    await this.messages.updateMany(
      { hiddenFor: username },
      { $pull: { hiddenFor: username } },
    );
    await this.messages.updateMany(
      { 'poll.votes.username': username },
      { $pull: { 'poll.votes': { username } } },
    );
    await this.messages.updateMany(
      { 'event.answers.username': username },
      { $pull: { 'event.answers': { username } } },
    );
    for (const part of ['by', 'doneBy']) {
      const field = `list.items.${part}`;
      await this.messages.updateMany(
        { [field]: username },
        { $set: { [`list.items.$[mine].${part}`]: NOBODY } },
        { arrayFilters: [{ [`mine.${part}`]: username }] },
      );
    }
    // Nobody can finish a game with someone who is gone.
    await this.messages.updateMany(
      { 'game.players': username, 'game.end': { $exists: false } },
      { $set: { 'game.end': 'stopped' } },
    );
    await this.messages.updateMany(
      { 'game.players': username },
      { $set: { 'game.players.$[mine]': NOBODY } },
      { arrayFilters: [{ mine: username }] },
    );
    await this.messages.updateMany(
      { 'game.winner': username },
      { $set: { 'game.winner': NOBODY } },
    );
    await this.messages.updateMany(
      { 'bill.shares.username': username },
      { $set: { 'bill.shares.$[mine].username': NOBODY } },
      { arrayFilters: [{ 'mine.username': username }] },
    );
    await this.messages.updateMany(
      { 'bill.payer': username },
      { $set: { 'bill.payer': NOBODY } },
    );
    await this.messages.updateMany(
      { contact: username },
      { $set: { contact: NOBODY } },
    );
    await this.reports.deleteMany({
      $or: [{ from: username }, { author: username }],
    });
    await this.saved.forgetPerson(username);
    await this.reminders.forgetPerson(username);
    await this.stickers.forgetPerson(username);
  }

  // ---- Helpers ----

  /** A message in a room this person is in. The same answer for every other case. */
  async find(
    username: string,
    id: string,
    alsoCleared = false,
  ): Promise<MessageDocument> {
    if (!this.changeLimit.allow(username)) {
      throw tooFast('You are going too fast. Wait a few seconds.');
    }
    const message = await this.messages.findOne({
      _id: new Types.ObjectId(id),
      deletedAt: { $exists: false },
    });
    const member =
      message &&
      (await this.memberships.findOne({ room: message.room, username }));
    if (!member || !(alsoCleared || stillHas(member, message))) {
      throw new NotFoundException('This message does not exist any more');
    }
    return message;
  }

  /** Changes a message, unless it was deleted a moment ago. */
  private async change(message: MessageDocument, update: object) {
    const changed = await this.messages.findOneAndUpdate(
      { _id: message._id, deletedAt: { $exists: false } },
      update,
      { returnDocument: 'after' },
    );
    if (!changed) {
      throw new NotFoundException('This message does not exist any more');
    }
    return changed;
  }

  async showChange(message: MessageDocument, to: 'members' | 'viewers') {
    const before = this.showing.get(message.id);
    const now = this.showNewest(message, to, before);
    this.showing.set(message.id, now);
    try {
      return await now;
    } finally {
      if (this.showing.get(message.id) === now) this.showing.delete(message.id);
    }
  }

  /** One after the other: when two people vote at once, the older view never comes last. */
  private async showNewest(
    message: MessageDocument,
    to: 'members' | 'viewers',
    before?: Promise<unknown>,
  ) {
    await before?.catch(() => {});
    const newest = await this.messages.findById(message._id);
    const [view] = await this.views.present([newest ?? message]);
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

/** Everything in a message that people wrote themselves. */
const SEARCHED = [
  'content',
  'file.name',
  'list.items.text',
  'poll.options',
  'event.place',
];
const says = (text: string) => ({
  $or: SEARCHED.map((where) => ({ [where]: containsText(text) })),
});

const called = (names: string[]) => ({
  username: { $in: names },
  notify: { $ne: 'off' as const },
});

/** The person who plans it comes. */
function eventOf(
  { eventAt, eventMinutes, eventPlace }: SendMessageDto,
  sender: string,
): ChatEvent | undefined {
  if (!eventAt) return undefined;
  const startsAt = inFuture(eventAt);
  const before = new Date(startsAt.getTime() - REMIND_BEFORE_MS);
  return {
    startsAt,
    endsAt: eventMinutes
      ? new Date(startsAt.getTime() + eventMinutes * 60_000)
      : undefined,
    place: eventPlace ?? '',
    answers: [{ username: sender, answer: 'going' }],
    remindAt: before.getTime() > Date.now() ? before : startsAt,
  };
}

/**
 * A text and/or a picture or document. Everything else is sent on its own, some of it with
 * a text that says what it is.
 */
function checkContent(content: string, dto: SendMessageDto) {
  const about = dto.eventPlace ?? dto.eventMinutes;
  if (about !== undefined && !dto.eventAt) {
    throw new BadRequestException('Choose a date and a time');
  }
  if ((dto.lat === undefined) !== (dto.lng === undefined)) {
    throw new BadRequestException('A location has a latitude and a longitude');
  }
  if (dto.once && !dto.imageId) {
    throw new BadRequestException('Choose a picture');
  }
  const { billAmount, billCurrency, billPeople, billPaidBy } = dto;
  const parts = [billAmount, billCurrency, billPeople];
  const bill = parts.find((part) => part !== undefined);
  const isBill = bill !== undefined || billPaidBy !== undefined;
  if (isBill && parts.includes(undefined)) {
    throw new BadRequestException(
      'A bill needs an amount, a currency and people',
    );
  }
  if (dto.voiceId && !dto.voiceSeconds) {
    throw new BadRequestException('Say how long the recording is');
  }
  const alone: { given: unknown; what: string; needs?: string }[] = [
    { given: dto.sticker, what: 'A sticker' },
    { given: dto.voiceId, what: 'A voice message' },
    { given: dto.lat, what: 'A location' },
    { given: dto.contact, what: 'A contact' },
    { given: dto.game, what: 'A game' },
    { given: bill, what: 'A bill', needs: 'to say what it was for' },
    { given: dto.eventAt, what: 'An event', needs: 'a name' },
    { given: dto.pollOptions, what: 'A poll', needs: 'a question' },
    { given: dto.listItems, what: 'A checklist', needs: 'a name' },
  ].filter(({ given }) => given !== undefined);
  if (alone.length) {
    const [{ what, needs }] = alone;
    if (needs && !content) {
      throw new BadRequestException(`${what} needs ${needs}`);
    }
    const more = alone.length > 1 || dto.imageId || dto.fileId;
    if (more || (content && !needs)) {
      throw new BadRequestException(`${what} is sent on its own`);
    }
  } else if (dto.imageId && dto.fileId) {
    throw new BadRequestException(
      'Send the picture and the document in separate messages',
    );
  } else if (!content && !dto.imageId && !dto.fileId) {
    throw new BadRequestException('Write a message or add a picture');
  }
}

const filesOf = (dto: SendMessageDto): Pick<Message, 'image' | 'voice'> => ({
  image: dto.imageId
    ? { id: dto.imageId, width: dto.imageWidth, height: dto.imageHeight }
    : undefined,
  voice: dto.voiceId
    ? { id: dto.voiceId, seconds: dto.voiceSeconds! }
    : undefined,
});

export const newItem = (text: string, by: string): ListItem => ({
  id: randomUUID(),
  text,
  by,
});

/** Five decimals are about one metre. More would only pretend to be exact. */
const locationOf = ({ lat, lng }: SendMessageDto): Location | undefined =>
  lat === undefined || lng === undefined
    ? undefined
    : { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };

/** In a chat where messages disappear: when one from now, or about that moment, does. */
const goneAfter = ({ keepHours }: Room, moment = new Date()) =>
  keepHours ? new Date(moment.getTime() + keepHours * HOUR_MS) : undefined;

/** Only the people who run a room may call everybody in it. */
const callsEveryone = (content: string, room: string, role: Role) =>
  role !== 'member' && !isDirect(room) && EVERYONE.test(content);

const tooFast = (text: string) =>
  new HttpException(text, HttpStatus.TOO_MANY_REQUESTS);
