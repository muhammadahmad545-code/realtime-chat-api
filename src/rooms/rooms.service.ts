import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomInt } from 'crypto';
import { Model, Types } from 'mongoose';
import { filesIn, Message } from '../chat/chat.schemas';
import { MessageView, MessageViews } from '../chat/message-views';
import { containsText, isDuplicateKey } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { DirectService } from '../direct/direct.service';
import { ImagesService } from '../images/images.service';
import { LaterService } from '../later/later.service';
import { RemindersService } from '../reminders/reminders.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SavedService } from '../saved/saved.service';
import { StickersService } from '../stickers/stickers.service';
import { UsersService } from '../users/users.service';
import type { PublicUser } from '../users/users.service';
import {
  mayHandle,
  MembersService,
  mutedUntil,
  NO_ROOM,
} from './members.service';
import { ChangeRoomDto, CreateRoomDto } from './rooms.dto';
import {
  Ban,
  isCleared,
  isDirect,
  Member,
  MemberDocument,
  Mute,
  Notify,
  readableBy,
  Report,
  Role,
  Room,
  RoomDocument,
  stillHas,
  titleOf,
} from './rooms.schemas';

const DISCOVER_LIMIT = 60;
const MAX_OWNED_ROOMS = 20;
/** Counting stops here; the website shows "99+". */
const UNREAD_LIMIT = 100;

export interface RoomInfo {
  /** Its address, which never changes. */
  name: string;
  /** What people call it. Empty for a conversation between two people. */
  title: string;
  icon: string;
  picture: string | null;
  description: string;
  visibility: 'public' | 'private';
  capacity: number;
  memberCount: number;
  createdAt: string;
  /** New messages disappear after this many hours. 0 keeps them. */
  keepHours: number;
  /** Only the owner and admins write. */
  adminsOnly: boolean;
  /** The other person, when this is a direct conversation. */
  person: PublicUser | null;
}
export interface RoomSummary extends RoomInfo {
  role: Role;
  notify: Notify;
  /** Kept above the other chats. */
  top: boolean;
  favourite: boolean;
  /** Your own lists that it is on. */
  lists: string[];
  /** How this chat looks and sounds for you. Empty like your other chats. */
  colour: string;
  backdrop: string;
  sound: string;
  /** Put aside, apart from the others. */
  archived: boolean;
  /** When a mute of your own ends by itself. */
  quietUntil: string | null;
  mutedUntil: string | null;
  online: number;
  lastMessage: MessageView | null;
  unread: number;
  /** Marked as unread by hand. */
  marked: boolean;
  /** How many of the unread messages name you. */
  mentions: number;
}

const toInfo = (
  room: RoomDocument,
  person: PublicUser | null = null,
): RoomInfo => ({
  name: room.name,
  title: titleOf(room),
  icon: room.icon,
  picture: room.picture ?? null,
  description: room.description,
  visibility: room.visibility,
  capacity: room.capacity,
  memberCount: room.memberCount,
  createdAt: room.createdAt.toISOString(),
  keepHours: room.keepHours,
  adminsOnly: !!room.adminsOnly,
  person,
});

/** What a chat is to one of its members. */
const yours = (member: Member) => ({
  role: member.role,
  notify: member.notify,
  top: !!member.top,
  favourite: !!member.favourite,
  lists: member.lists ?? [],
  colour: member.colour ?? '',
  backdrop: member.backdrop ?? '',
  sound: member.sound ?? '',
  archived: !!member.archived,
  quietUntil: member.quietUntil?.toISOString() ?? null,
  mutedUntil: mutedUntil(member)?.toISOString() ?? null,
});

/** Whether a chat belongs on this person's list. */
function isShown({ name, lastMessageId }: RoomDocument, member: Member) {
  const { hiddenUpTo } = member;
  if (!lastMessageId) return !isDirect(name) && !hiddenUpTo;
  return !hiddenUpTo || lastMessageId.toString() > hiddenUpTo.toString();
}

@Injectable()
export class RoomsService implements OnModuleInit, OnApplicationBootstrap {
  private readonly createLimit = new RateLimiter(10, 10 * 60_000);

  constructor(
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    @InjectModel(Ban.name) private readonly bans: Model<Ban>,
    @InjectModel(Mute.name) private readonly mutes: Model<Mute>,
    @InjectModel(Report.name) private readonly reports: Model<Report>,
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    private readonly members: MembersService,
    private readonly direct: DirectService,
    private readonly users: UsersService,
    private readonly views: MessageViews,
    private readonly notifications: NotificationsService,
    private readonly images: ImagesService,
    private readonly stickers: StickersService,
    private readonly saved: SavedService,
    private readonly later: LaterService,
    private readonly reminders: RemindersService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.rooms.init();
  }

  /** The server may have stopped while a room was being deleted. */
  async onApplicationBootstrap() {
    for (const { name } of await this.rooms.find({ closing: true })) {
      await this.erase(name);
    }
  }

  async create(username: string, dto: CreateRoomDto): Promise<RoomInfo> {
    const owned = { username, role: 'owner' as const };
    if ((await this.memberships.countDocuments(owned)) >= MAX_OWNED_ROOMS) {
      throw new ConflictException(
        `You can own up to ${MAX_OWNED_ROOMS} groups. Delete one first`,
      );
    }
    if (!this.createLimit.allow(username)) {
      throw new HttpException(
        'You are making many groups. Wait a few minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const room = await this.save(dto);
    await this.members.welcome(
      await this.memberships.create({ ...owned, room: room.name }),
    );
    this.live.publicRoomsChanged();
    return toInfo(room);
  }

  /**
   * A group gets an address that looks like its name. Private ones always have something
   * random in it, so nobody can find out by trying that such a group exists. One that was
   * public before keeps its address, because links to it are out there.
   */
  private async save(dto: CreateRoomDto): Promise<RoomDocument> {
    const words = addressOf(dto.title);
    let name = dto.visibility === 'private' || !words ? unique(words) : words;
    for (let tries = 0; ; tries++) {
      try {
        return await this.rooms.create({ ...dto, name, memberCount: 1 });
      } catch (error) {
        if (!isDuplicateKey(error) || tries >= 5) throw error;
        name = unique(words);
      }
    }
  }

  /**
   * The groups and conversations someone is in: kept on top, then the most recently active.
   * Or those they took off their list, so that they can still be found.
   */
  async mine(username: string, offList = false): Promise<RoomSummary[]> {
    const memberships = await this.members.roomsOf(username);
    const byRoom = new Map(memberships.map((member) => [member.room, member]));
    const found = await this.rooms.find({ name: { $in: [...byRoom.keys()] } });
    const rooms = found.filter((room) => {
      const shown = isShown(room, byRoom.get(room.name)!);
      if (!offList) return shown;
      // Someone who only looked at an empty conversation is not given away.
      return !shown && (!isDirect(room.name) || !!room.lastMessageId);
    });
    const [blind, people, last] = await Promise.all([
      this.users.hides('online', username),
      this.direct.peopleIn(rooms, username),
      this.lastIn(rooms, byRoom),
    ]);
    const lastByRoom = new Map(
      (await this.views.present(last)).map((view) => [view.room, view]),
    );

    const summaries = await Promise.all(
      rooms.map(async (room) => {
        const member = byRoom.get(room.name)!;
        return {
          ...toInfo(room, people.get(room.name)),
          ...yours(member),
          marked: !!member.markedUnread,
          online: blind ? 0 : this.live.presence.count(room.name),
          lastMessage: lastByRoom.get(room.name) ?? null,
          ...(await this.unread(member, room.lastMessageId)),
        };
      }),
    );
    const active = (room: RoomSummary) =>
      room.lastMessage?.createdAt ?? room.createdAt;
    return summaries.sort(
      (a, b) =>
        Number(b.top) - Number(a.top) || active(b).localeCompare(active(a)),
    );
  }

  /** The newest message this person has in each room. */
  private async lastIn(
    rooms: RoomDocument[],
    byRoom: Map<string, MemberDocument>,
  ) {
    const known = rooms.filter((room) => room.lastMessageId);
    const found = await this.messages.find({
      _id: { $in: known.map((room) => room.lastMessageId!) },
    });
    const theirs = found.filter((message) =>
      stillHas(byRoom.get(message.room)!, message),
    );
    // Where the newest one is gone, the one before it takes its place.
    const there = new Set(theirs.map((message) => message.room));
    const older = await Promise.all(
      known
        .map((room) => ({ room, member: byRoom.get(room.name)! }))
        .filter(
          ({ room, member }) =>
            !there.has(room.name) && !isCleared(member, room.lastMessageId!),
        )
        .map(({ member }) =>
          this.messages.findOne(readableBy([member])).sort({ _id: -1 }),
        ),
    );
    return [...theirs, ...older.flatMap((message) => message ?? [])];
  }

  private async unread(member: MemberDocument, lastMessageId?: Types.ObjectId) {
    const { username, readUpTo } = member;
    if (
      !lastMessageId ||
      readUpTo?.equals(lastMessageId) ||
      isCleared(member, lastMessageId)
    ) {
      return { unread: 0, mentions: 0 };
    }
    const isNew = {
      ...readableBy([member]),
      sender: { $ne: username },
      deletedAt: { $exists: false },
      // They were part of the others themselves.
      'call.result': { $nin: ['answered', 'declined'] },
    };
    const after = readUpTo ? { _id: { $gt: readUpTo } } : {};
    const count = (filter: object) =>
      this.messages
        .countDocuments({ $and: [isNew, after, filter] })
        .limit(UNREAD_LIMIT);
    const unread = await count({});
    return {
      unread,
      mentions: unread
        ? await count({ $or: [{ mentions: username }, { everyone: true }] })
        : 0,
    };
  }

  /** Public rooms, the most recently active first. */
  async discover(username: string, text = '') {
    const matches = containsText(text.replace(/^#/, ''));
    const [order, mine, hidden] = await Promise.all([
      this.rooms.aggregate<{ _id: Types.ObjectId }>([
        {
          $match: {
            visibility: { $ne: 'private' },
            closing: { $ne: true },
            ...(text && {
              $or: [
                { title: matches },
                { name: matches },
                { description: matches },
              ],
            }),
          },
        },
        // Ids start with the time, so a new room without messages is not left at the end.
        { $project: { active: { $ifNull: ['$lastMessageId', '$_id'] } } },
        { $sort: { active: -1 } },
        { $limit: DISCOVER_LIMIT },
      ]),
      this.members.roomsOf(username),
      this.users.hides('online', username),
    ]);
    const found = await this.rooms.find({ _id: { $in: order } });
    const byId = new Map(found.map((room) => [room.id, room]));
    const rooms = order.flatMap(({ _id }) => byId.get(_id.toString()) ?? []);
    const joined = new Set(mine.map((member) => member.room));
    return rooms.map((room) => ({
      ...toInfo(room),
      online: hidden ? 0 : this.live.presence.count(room.name),
      joined: joined.has(room.name),
    }));
  }

  /** A room and the people in it, for members. */
  async details(username: string, name: string) {
    const me = await this.members.need(name, username);
    const [room, members] = await Promise.all([
      this.rooms.findOne({ name }),
      this.members.list(name, username),
    ]);
    if (!room) throw new NotFoundException(NO_ROOM);
    const person = (await this.direct.peopleIn([room], username)).get(name);
    const quiet = person && (await this.direct.quietAmong([name], username));
    return {
      ...toInfo(room, person),
      blocked:
        !!person && (await this.direct.isBlocked(username, person.username)),
      ...yours(me),
      /** When the other person of a conversation was here last, if they show it. */
      lastSeen:
        person && !quiet?.size
          ? await this.users.lastSeen(person.username, username)
          : null,
      members,
    };
  }

  /** Admins may change how a room looks; only the owner decides who can get in. */
  async change(username: string, name: string, dto: ChangeRoomDto) {
    const access = dto.visibility !== undefined || dto.capacity !== undefined;
    await this.members.need(name, username, access ? 'owner' : 'admin');
    const room = await this.rooms.findOne({ name });
    if (!room) throw new NotFoundException(NO_ROOM);
    if (dto.capacity !== undefined && dto.capacity < room.memberCount) {
      throw new BadRequestException(
        `${room.memberCount} people are already in this group`,
      );
    }
    const sent = Object.entries(dto).filter(([, value]) => value !== undefined);
    const closes = room.visibility === 'public' && dto.visibility === 'private';
    room.set(Object.fromEntries(sent));
    await room.save();
    if (closes) {
      // Members could invite people while it was public.
      const staff = await this.members.staffOf(name);
      await this.notifications.forgetInvitesTo(name, { $nin: staff });
    }
    const info = toInfo(room);
    this.live.toMembers(name, 'room:update', info);
    this.live.publicRoomsChanged();
    return info;
  }

  /** Changes or takes away the picture of a group. */
  async setPicture(username: string, name: string, data: Buffer | null) {
    if (isDirect(name)) throw new NotFoundException(NO_ROOM);
    await this.members.need(name, username, 'admin');
    let picture: string | undefined;
    if (data) {
      picture = await this.images.upload(data, username);
      await this.images.claim(picture, username);
    }
    const before = await this.rooms.findOneAndUpdate(
      { name, closing: { $ne: true } },
      picture ? { $set: { picture } } : { $unset: { picture: 1 } },
      { returnDocument: 'before' },
    );
    if (!before) {
      if (picture) await this.images.remove([picture]);
      throw new NotFoundException(NO_ROOM);
    }
    if (before.picture) await this.images.remove([before.picture]);
    before.picture = picture;
    const info = toInfo(before);
    this.live.toMembers(name, 'room:update', info);
    this.live.publicRoomsChanged();
    return info;
  }

  /** Only for messages from now on: nobody loses what was written before. */
  async setTimer(username: string, name: string, keepHours: number) {
    if (isDirect(name)) await this.members.needVoice(name, username);
    else await this.members.need(name, username, 'admin');
    await this.rooms.updateOne({ name }, { $set: { keepHours } });
    this.live.toMembers(name, 'room:update', { name, keepHours });
  }

  /** What the page behind an invitation link shows. */
  async byInvite(username: string, code: string) {
    const room = await this.rooms.findOne({
      inviteCode: code,
      closing: { $ne: true },
    });
    if (!room) {
      throw new NotFoundException('This invitation does not work any more');
    }
    const joined = await this.memberships.exists({ room: room.name, username });
    return { ...toInfo(room), joined: !!joined };
  }

  async joinByInvite(username: string, code: string) {
    const { name } = await this.byInvite(username, code);
    await this.members.join(name, username, code);
    return { name };
  }

  /**
   * What members reported. A report about yourself is only shown when nobody else could
   * deal with it.
   */
  async reportsIn(username: string, name: string) {
    await this.members.need(name, username, 'admin');
    const [reports, staff] = await Promise.all([
      this.reports.find({ room: name }).sort({ createdAt: -1 }).limit(50),
      this.members.staffOf(name),
    ]);
    return reports
      .filter((report) => mayHandle(username, report, staff))
      .map((report) => ({
        _id: report.id,
        messageId: report.messageId.toString(),
        from: report.from,
        author: report.author,
        text: report.text,
        reason: report.reason,
        createdAt: report.createdAt.toISOString(),
      }));
  }

  async closeReport(username: string, name: string, id: string) {
    await this.members.need(name, username, 'admin');
    const staff = await this.members.staffOf(name);
    const report = await this.reports.findOne({
      _id: new Types.ObjectId(id),
      room: name,
    });
    if (!report || !mayHandle(username, report, staff)) return;
    await report.deleteOne();
    staff
      .filter((person) => mayHandle(person, report, staff))
      .forEach((person) => this.live.toUser(person, 'reports', { name }));
  }

  async remove(username: string, name: string) {
    await this.members.need(name, username, 'owner');
    await this.erase(name);
  }

  /** Takes someone out of all their rooms. Rooms they own get a new owner or are deleted. */
  async forgetPerson(username: string) {
    for (const { room, role } of await this.members.roomsOf(username)) {
      if (isDirect(room)) {
        await this.leaveDirect(room, username);
        continue;
      }
      if (role === 'owner') {
        const heir = await this.members.findHeir(room, username);
        if (!heir) {
          await this.erase(room);
          continue;
        }
        await this.members.handOver(room, username, heir);
      }
      await this.members.remove(room, username, 'left');
    }
    await this.bans.deleteMany({ username });
    await this.mutes.deleteMany({ username });
    await this.direct.forgetBlocks(username);
  }

  /** Deleted when nobody is left to read it. */
  private async leaveDirect(name: string, username: string) {
    const [room, others] = await Promise.all([
      this.rooms.findOne({ name }),
      this.memberships.exists({ room: name, username: { $ne: username } }),
    ]);
    if (!others || !room?.lastMessageId) return this.erase(name);
    await this.members.remove(name, username, 'left');
    await this.direct.forgetPersonIn(name, username);
  }

  private async erase(name: string) {
    // First nobody can get in, last the room itself goes: if the server stops halfway, it
    // finishes when it starts again. The name stays taken until all messages are gone.
    await this.rooms.updateOne({ name }, { $set: { closing: true } });
    await this.memberships.deleteMany({ room: name });
    await this.live.closeRoom(name);
    const kinds = ['image', 'voice', 'file', 'sticker'];
    const [room, files] = await Promise.all([
      this.rooms.findOne({ name }),
      this.messages
        .find({
          room: name,
          $or: kinds.map((kind) => ({ [kind]: { $exists: true } })),
        })
        .select(kinds.join(' ')),
    ]);
    await this.messages.deleteMany({ room: name });
    await Promise.all([
      this.images.remove([
        ...filesIn(...files),
        ...(room?.picture ? [room.picture] : []),
      ]),
      this.stickers.release(files.map((message) => message.sticker)),
      this.bans.deleteMany({ room: name }),
      this.mutes.deleteMany({ room: name }),
      this.reports.deleteMany({ room: name }),
      this.notifications.forgetRoom(name),
      this.saved.forgetRoom(name),
      this.later.forgetRoom(name),
      this.reminders.forgetRoom(name),
    ]);
    // Someone who was joining in that very moment.
    await this.memberships.deleteMany({ room: name });
    await this.rooms.deleteOne({ name });
    this.live.publicRoomsChanged();
  }
}

const MAX_WORDS = 23;
const SIX_LETTERS = 36 ** 6;

/** "Weekend Cricket!" becomes "weekend-cricket". Nothing is left of a name in Urdu. */
const addressOf = (title: string) =>
  title
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, MAX_WORDS)
    .replace(/-$/, '');

const unique = (words: string) =>
  `${words || 'group'}-${randomInt(SIX_LETTERS).toString(36).padStart(6, '0')}`;
