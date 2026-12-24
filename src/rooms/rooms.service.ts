import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Message } from '../chat/chat.schemas';
import { MessageView, MessageViews } from '../chat/message-views';
import { containsText, isDuplicateKey } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MembersService, mutedUntil, NO_ROOM } from './members.service';
import { ChangeRoomDto, CreateRoomDto } from './rooms.dto';
import {
  Ban,
  Member,
  MemberDocument,
  Notify,
  Report,
  Role,
  Room,
  RoomDocument,
} from './rooms.schemas';

const DISCOVER_LIMIT = 60;
const MAX_OWNED_ROOMS = 20;
/** Counting stops here; the website shows "99+". */
const UNREAD_LIMIT = 100;

export interface RoomInfo {
  name: string;
  icon: string;
  description: string;
  visibility: 'public' | 'private';
  capacity: number;
  memberCount: number;
  createdAt: string;
}
export interface RoomSummary extends RoomInfo {
  role: Role;
  notify: Notify;
  mutedUntil: string | null;
  online: number;
  lastMessage: MessageView | null;
  unread: number;
  /** How many of the unread messages name you. */
  mentions: number;
}

const toInfo = (room: RoomDocument): RoomInfo => ({
  name: room.name,
  icon: room.icon,
  description: room.description,
  visibility: room.visibility,
  capacity: room.capacity,
  memberCount: room.memberCount,
  createdAt: room.createdAt.toISOString(),
});

@Injectable()
export class RoomsService implements OnModuleInit {
  private readonly createLimit = new RateLimiter(10, 10 * 60_000);

  constructor(
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(Member.name) private readonly memberships: Model<Member>,
    @InjectModel(Ban.name) private readonly bans: Model<Ban>,
    @InjectModel(Report.name) private readonly reports: Model<Report>,
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    private readonly members: MembersService,
    private readonly views: MessageViews,
    private readonly notifications: NotificationsService,
    private readonly images: ImagesService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.rooms.init();
  }

  async create(username: string, dto: CreateRoomDto): Promise<RoomInfo> {
    const owned = { username, role: 'owner' as const };
    if ((await this.memberships.countDocuments(owned)) >= MAX_OWNED_ROOMS) {
      throw new ConflictException(
        `You can own up to ${MAX_OWNED_ROOMS} rooms. Delete one first`,
      );
    }
    if (!this.createLimit.allow(username)) {
      throw new HttpException(
        'You are making many rooms. Wait a few minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    let room: RoomDocument;
    try {
      room = await this.rooms.create({ ...dto, memberCount: 1 });
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException('That room name is already taken');
      }
      throw error;
    }
    await this.members.welcome(
      await this.memberships.create({ ...owned, room: room.name }),
    );
    return toInfo(room);
  }

  /** The rooms someone is in, the most recently active first. */
  async mine(username: string): Promise<RoomSummary[]> {
    const memberships = await this.members.roomsOf(username);
    const byRoom = new Map(memberships.map((member) => [member.room, member]));
    const rooms = await this.rooms.find({ name: { $in: [...byRoom.keys()] } });
    const last = await this.messages.find({
      _id: { $in: rooms.flatMap((room) => room.lastMessageId ?? []) },
    });
    const lastByRoom = new Map(
      (await this.views.present(last)).map((view) => [view.room, view]),
    );

    const summaries = await Promise.all(
      rooms.map(async (room) => {
        const member = byRoom.get(room.name)!;
        return {
          ...toInfo(room),
          role: member.role,
          notify: member.notify,
          mutedUntil: mutedUntil(member)?.toISOString() ?? null,
          online: this.live.presence.count(room.name),
          lastMessage: lastByRoom.get(room.name) ?? null,
          ...(await this.unread(member, room.lastMessageId)),
        };
      }),
    );
    const active = (room: RoomSummary) =>
      room.lastMessage?.createdAt ?? room.createdAt;
    return summaries.sort((a, b) => active(b).localeCompare(active(a)));
  }

  private async unread(
    { room, username, readUpTo }: MemberDocument,
    lastMessageId?: Types.ObjectId,
  ) {
    if (!lastMessageId || readUpTo?.equals(lastMessageId)) {
      return { unread: 0, mentions: 0 };
    }
    const isNew = {
      room,
      sender: { $ne: username },
      deletedAt: { $exists: false },
      ...(readUpTo && { _id: { $gt: readUpTo } }),
    };
    const count = (filter: object) =>
      this.messages.countDocuments({ ...isNew, ...filter }).limit(UNREAD_LIMIT);
    const unread = await count({});
    return {
      unread,
      mentions: unread ? await count({ mentions: username }) : 0,
    };
  }

  /** Public rooms, the most recently active first. */
  async discover(username: string, text = '') {
    const matches = containsText(text.replace(/^#/, ''));
    const [rooms, mine] = await Promise.all([
      this.rooms
        .find({
          visibility: { $ne: 'private' },
          ...(text && { $or: [{ name: matches }, { description: matches }] }),
        })
        .sort({ lastMessageId: -1, _id: -1 })
        .limit(DISCOVER_LIMIT),
      this.members.roomsOf(username),
    ]);
    const joined = new Set(mine.map((member) => member.room));
    return rooms.map((room) => ({
      ...toInfo(room),
      online: this.live.presence.count(room.name),
      joined: joined.has(room.name),
    }));
  }

  /** A room and the people in it, for members. */
  async details(username: string, name: string) {
    const me = await this.members.need(name, username);
    const [room, members] = await Promise.all([
      this.rooms.findOne({ name }),
      this.members.list(name),
    ]);
    if (!room) throw new NotFoundException(NO_ROOM);
    return {
      ...toInfo(room),
      role: me.role,
      notify: me.notify,
      mutedUntil: mutedUntil(me)?.toISOString() ?? null,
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
        `${room.memberCount} people are already in this room`,
      );
    }
    const sent = Object.entries(dto).filter(([, value]) => value !== undefined);
    room.set(Object.fromEntries(sent));
    await room.save();
    const info = toInfo(room);
    this.live.toMembers(name, 'room:update', info);
    return info;
  }

  /** What the page behind an invitation link shows. */
  async byInvite(username: string, code: string) {
    const room = await this.rooms.findOne({ inviteCode: code });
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

  async reportsIn(username: string, name: string) {
    await this.members.need(name, username, 'admin');
    const reports = await this.reports
      .find({ room: name })
      .sort({ createdAt: -1 })
      .limit(50);
    return reports.map((report) => ({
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
    await this.reports.deleteOne({ _id: new Types.ObjectId(id), room: name });
  }

  async remove(username: string, name: string) {
    await this.members.need(name, username, 'owner');
    await this.erase(name);
  }

  /** Takes someone out of all their rooms. Rooms they own get a new owner or are deleted. */
  async forgetPerson(username: string) {
    for (const { room, role } of await this.members.roomsOf(username)) {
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
  }

  private async erase(name: string) {
    // The room goes first, so nobody can join or write while the rest is removed.
    await this.rooms.deleteOne({ name });
    await this.memberships.deleteMany({ room: name });
    await this.live.closeRoom(name);
    const pictures = await this.messages
      .find({ room: name, image: { $exists: true } })
      .select('image');
    await Promise.all([
      this.images.remove(pictures.map((message) => message.image!.id)),
      this.messages.deleteMany({ room: name }),
      this.bans.deleteMany({ room: name }),
      this.reports.deleteMany({ room: name }),
      this.notifications.forgetRoom(name),
    ]);
  }
}
