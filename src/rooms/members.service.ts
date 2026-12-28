import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomBytes } from 'crypto';
import { Model } from 'mongoose';
import { isDuplicateKey } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { DirectService } from '../direct/direct.service';
import { RemindersService } from '../reminders/reminders.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PublicUser, UsersService } from '../users/users.service';
import {
  ChangeMemberDto,
  ListOfChatsDto,
  MAX_LISTS_PER_CHAT,
  MyRoomDto,
} from './rooms.dto';
import {
  Ban,
  DIRECT_NAME,
  DIRECT_PREFIX,
  isDirect,
  MAX_MEMBERS,
  Member,
  MemberDocument,
  Mute,
  rank,
  Role,
  Room,
  titleOf,
} from './rooms.schemas';
import { Message } from '../chat/chat.schemas';

/** The same answer for a missing and a private room, so private rooms stay hidden. */
export const NO_ROOM = 'This group does not exist, or it is private';
const MAX_ROOMS_PER_PERSON = 200;
const MAX_KNOWN = 50;
const MAX_LISTS = 20;

export interface MemberView {
  user: PublicUser;
  role: Role;
  mutedUntil: string | null;
  online: boolean;
}

export const mutedUntil = (member: Member) =>
  member.mutedUntil && member.mutedUntil.getTime() > Date.now()
    ? member.mutedUntil
    : null;

/** Who is in a room and what they may do there. Every permission check is here. */
@Injectable()
export class MembersService implements OnModuleInit {
  private readonly inviteLimit = new RateLimiter(20, 10 * 60_000);

  private readonly onGone: ((
    room: string,
    username: string,
  ) => Promise<void>)[] = [];

  constructor(
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(Member.name) private readonly members: Model<Member>,
    @InjectModel(Ban.name) private readonly bans: Model<Ban>,
    @InjectModel(Mute.name) private readonly mutes: Model<Mute>,
    private readonly users: UsersService,
    private readonly direct: DirectService,
    private readonly notifications: NotificationsService,
    private readonly reminders: RemindersService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await Promise.all([
      this.members.init(),
      this.bans.init(),
      this.mutes.init(),
    ]);
  }

  // ---- Permission checks ----

  /** Throws unless this person is in the room, with at least the given role. */
  async need(
    room: string,
    username: string,
    role: Role = 'member',
  ): Promise<MemberDocument> {
    const member = await this.members.findOne({ room, username });
    if (!member) {
      const isPublic = await this.rooms.exists({
        name: room,
        visibility: { $ne: 'private' },
        closing: { $ne: true },
      });
      if (!isPublic) throw new NotFoundException(NO_ROOM);
      throw new ForbiddenException('Join the group first');
    }
    if (rank(member.role) < rank(role)) {
      throw new ForbiddenException(
        role === 'owner'
          ? 'Only the owner of the group can do this'
          : 'Only the owner and admins of the group can do this',
      );
    }
    return member;
  }

  /** Throws when this person may only read for now. */
  async needVoice(room: string, username: string) {
    const member = await this.need(room, username);
    if (mutedUntil(member)) {
      throw new ForbiddenException('You are muted in this group for now');
    }
    if (isDirect(room)) await this.direct.needOpen(room, username);
    return member;
  }

  /** Throws when this person may not write messages here. */
  async needPen(room: string, username: string) {
    const member = await this.needVoice(room, username);
    if (
      member.role === 'member' &&
      (await this.rooms.exists({ name: room, adminsOnly: true }))
    ) {
      throw new ForbiddenException('Only admins can write in this group');
    }
    return member;
  }

  /** Throws unless `actor` ranks above `username`. Someone who has left ranks lowest. */
  async needRankOver(room: string, actor: string, username: string) {
    const [me, them] = await Promise.all([
      this.need(room, actor, 'admin'),
      this.members.findOne({ room, username }),
    ]);
    if (actor === username || rank(me.role) <= rank(them?.role ?? 'member')) {
      throw new ForbiddenException(
        'You can only do this to people with a lower role than yours',
      );
    }
    return them;
  }

  /** Something of your own, or for admins of people with a lower role. */
  async needOwnOrRankOver(
    message: Pick<Message, 'room' | 'sender'>,
    me: string,
  ) {
    if (message.sender === me) return;
    await this.needRankOver(message.room, me, message.sender);
  }

  /** What admins decide in a group, and either person in a chat between two. */
  async needToDecide(room: string, username: string) {
    if (isDirect(room)) await this.needVoice(room, username);
    else await this.need(room, username, 'admin');
  }

  // ---- Coming and going ----

  /**
   * Makes someone a member. Public rooms are open; a private room needs its link code
   * or an invitation. Does nothing for people who are already in.
   */
  async join(name: string, username: string, code?: string) {
    const room = await this.rooms.findOne({ name }).select('+inviteCode');
    if (!room || room.closing) throw new NotFoundException(NO_ROOM);
    const already = await this.members.findOne({ room: name, username });
    if (already) return already;

    if (room.visibility === 'private') {
      const allowed =
        (code && code === room.inviteCode) ||
        (await this.notifications.isInvited(username, name));
      if (!allowed) throw new NotFoundException(NO_ROOM);
    }
    if (await this.bans.exists({ room: name, username })) {
      throw new ForbiddenException('You were removed from this group');
    }
    const joined = await this.members.countDocuments({
      username,
      // Otherwise strangers could use up the places by writing to someone.
      room: { $not: DIRECT_NAME },
    });
    if (joined >= MAX_ROOMS_PER_PERSON) {
      throw new ConflictException(
        'You are in too many groups. Leave one first',
      );
    }

    // Counting and adding in one step: the last free place cannot be given out twice.
    const place = await this.rooms.findOneAndUpdate(
      {
        name,
        closing: { $ne: true },
        $expr: {
          $lt: [
            { $ifNull: ['$memberCount', 0] },
            { $ifNull: ['$capacity', MAX_MEMBERS] },
          ],
        },
      },
      { $inc: { memberCount: 1 } },
    );
    if (!place) throw new ConflictException('This group is full');
    try {
      // Leaving and coming back does not end a mute.
      const mute = await this.mutes.findOne({ room: name, username });
      const member = await this.members.create({
        room: name,
        username,
        mutedUntil: mute?.until,
        // Only rooms from before there were owners can be empty.
        role: (place.memberCount ?? 0) === 0 ? 'owner' : 'member',
        readUpTo: room.lastMessageId,
      });
      await mute?.deleteOne();
      await this.notifications.removeInvite(username, name);
      await this.welcome(member);
      this.live.publicRoomsChanged();
      return member;
    } catch (error) {
      await this.rooms.updateOne({ name }, { $inc: { memberCount: -1 } });
      if (isDuplicateKey(error)) return this.need(name, username);
      throw error;
    }
  }

  async leave(room: string, username: string) {
    const member = await this.need(room, username);
    if (isDirect(room)) {
      throw new BadRequestException('You can hide this conversation instead');
    }
    // Asked again when removing: they may be made the owner in this very moment.
    if (
      member.role === 'owner' ||
      !(await this.remove(room, username, 'left'))
    ) {
      throw new BadRequestException(
        'You own this group. Make someone else the owner first, or delete it',
      );
    }
  }

  async kick(room: string, actor: string, username: string, ban: boolean) {
    username = (await this.users.byUsername(username)).username;
    const target = await this.needRankOver(room, actor, username);
    if (ban) {
      await this.bans.updateOne(
        { room, username },
        { $setOnInsert: { by: actor, createdAt: new Date() } },
        { upsert: true },
      );
      await this.notifications.removeInvite(username, room);
    }
    await this.endInvitesOf(room, username, target?.role);
    if (target) await this.remove(room, username, ban ? 'banned' : 'removed');
  }

  /** Someone who may not invite any more: neither may what they sent before. */
  private async endInvitesOf(room: string, username: string, role?: Role) {
    await this.notifications.forgetInvitesTo(room, username);
    if (!role || role === 'member') return;
    // They know the secret of the link. The next admin who needs one gets a new one.
    await this.rooms.updateOne({ name: room }, { $unset: { inviteCode: 1 } });
  }

  async banned(room: string, actor: string): Promise<PublicUser[]> {
    await this.need(room, actor, 'admin');
    const bans = await this.bans.find({ room }).sort({ createdAt: -1 });
    const people = await this.users.publicOf(bans.map((ban) => ban.username));
    return [...people.values()];
  }

  async unban(room: string, actor: string, username: string) {
    await this.need(room, actor, 'admin');
    await this.bans.deleteOne({ room, username });
  }

  // ---- Roles, muting and settings ----

  async change(
    room: string,
    actor: string,
    username: string,
    { role, muteMinutes }: ChangeMemberDto,
  ) {
    const target = await this.needRankOver(room, actor, username);
    if (!target) throw new NotFoundException('They are not in this group');
    const before = target.role;
    if (role) {
      await this.need(room, actor, 'owner');
      target.role = role;
    }
    if (muteMinutes !== undefined) {
      target.mutedUntil = muteMinutes
        ? new Date(Date.now() + muteMinutes * 60_000)
        : undefined;
    }
    await target.save();
    if (before === 'admin' && target.role === 'member') {
      await this.endInvitesOf(room, username, before);
    }
    const view = await this.announce(target);
    const hidden = view.online && (await this.users.hides('online', actor));
    return hidden ? { ...view, online: false } : view;
  }

  /** The old owner stays as an admin. */
  async handOver(room: string, actor: string, username: string) {
    const me = await this.need(room, actor, 'owner');
    const target = await this.needRankOver(room, actor, username);
    if (!target) throw new NotFoundException('They are not in this group');
    // Only one of two hand-overs at the same moment finds an owner to replace.
    const mine = { room, username: actor };
    const { matchedCount } = await this.members.updateOne(
      { ...mine, role: 'owner' },
      { $set: { role: 'admin' } },
    );
    if (!matchedCount) {
      throw new ConflictException('This group already has a new owner');
    }
    const done = await this.members.updateOne(
      { room, username },
      { $set: { role: 'owner' }, $unset: { mutedUntil: 1 } },
    );
    if (!done.matchedCount) {
      await this.members.updateOne(mine, { $set: { role: 'owner' } });
      throw new NotFoundException('They are not in this group');
    }
    target.role = 'owner';
    target.mutedUntil = undefined;
    me.role = 'admin';
    await this.announce(target);
    await this.announce(me);
  }

  /** When an owner's account goes away: the most senior person takes over. */
  async findHeir(room: string, owner: string): Promise<string | undefined> {
    const others = { room, username: { $ne: owner } };
    const heir =
      (await this.members
        .findOne({ ...others, role: 'admin' })
        .sort({ joinedAt: 1 })) ??
      (await this.members.findOne(others).sort({ joinedAt: 1 }));
    return heir?.username;
  }

  /** What only matters to this person: notifications, and the place on their list. */
  async changeMine(room: string, username: string, dto: MyRoomDto) {
    const member = await this.need(room, username);
    if (dto.quietMinutes && dto.notify !== 'off') {
      throw new BadRequestException('Only a mute can end by itself');
    }
    if (dto.unmute) {
      if (member.notify === 'off') member.notify = member.notifyAfter ?? 'all';
      member.notifyAfter = undefined;
      member.quietUntil = undefined;
    } else if (dto.notify) {
      // What counted before the mute, also when it is made longer.
      const before =
        member.notify === 'off' ? member.notifyAfter : member.notify;
      const { quietMinutes } = dto;
      member.notify = dto.notify;
      member.notifyAfter = dto.notify === 'off' ? (before ?? 'all') : undefined;
      member.quietUntil = quietMinutes
        ? new Date(Date.now() + quietMinutes * 60_000)
        : undefined;
    }
    if (dto.favourite !== undefined) {
      member.favourite = dto.favourite || undefined;
    }
    if (dto.top !== undefined) member.top = dto.top || undefined;
    if (dto.archived !== undefined) {
      member.archived = dto.archived || undefined;
      if (dto.archived) member.top = undefined;
    } else if (dto.top) member.archived = undefined;
    if (dto.lists) await this.putOnLists(member, dto.lists);
    if (dto.colour !== undefined) member.colour = dto.colour || undefined;
    if (dto.backdrop !== undefined) member.backdrop = dto.backdrop || undefined;
    if (dto.sound !== undefined) member.sound = dto.sound || undefined;
    // Whoever wants it there wants to see it.
    if (dto.top || dto.favourite) member.hiddenUpTo = undefined;
    await member.save();
    this.live.toUser(username, 'rooms');
  }

  /**
   * Makes a list, gives it another name, changes which chats are on it, or deletes it:
   * then no chats are left. All in one go, so it is never half done.
   */
  async setList(username: string, { name, before, rooms }: ListOfChatsDto) {
    const all = await this.members.find({ username });
    const wanted = new Set(rooms);
    const same = (a: string, b?: string) =>
      a.toLowerCase() === b?.toLowerCase();
    const others = new Set(
      all
        .flatMap((member) => member.lists ?? [])
        .filter((l) => !same(l, before)),
    );
    if (wanted.size) {
      const taken = [...others].find((list) => same(list, name));
      if (taken) {
        throw new ConflictException(`You have a list called ${taken} already`);
      }
      if (others.size >= MAX_LISTS) throw tooManyLists();
    }
    const changes = all.flatMap((member) => {
      const old = member.lists ?? [];
      const lists = old.filter((list) => !same(list, before));
      const on = wanted.has(member.room);
      if (on) lists.push(name);
      if (on && lists.length > MAX_LISTS_PER_CHAT) {
        throw new BadRequestException(
          `A chat can be on up to ${MAX_LISTS_PER_CHAT} lists, and one of these is already`,
        );
      }
      if (lists.join('\n') === old.join('\n')) return [];
      const update = lists.length
        ? { $set: { lists } }
        : { $unset: { lists: 1 } };
      return [{ updateOne: { filter: { _id: member._id }, update } }];
    });
    if (!changes.length) return;
    await this.members.bulkWrite(changes);
    this.live.toUser(username, 'rooms');
  }

  /** "work" goes on the list "Work" when there is one. */
  private async putOnLists(member: MemberDocument, wanted: string[]) {
    const known: string[] = await this.members.distinct('lists', {
      username: member.username,
    });
    const names = wanted.map(
      (name) =>
        known.find((other) => other.toLowerCase() === name.toLowerCase()) ??
        name,
    );
    if (new Set([...known, ...names]).size > MAX_LISTS) {
      throw tooManyLists();
    }
    member.lists = names.length ? names : undefined;
  }

  /** People someone writes with or shares a group with, the closest first. */
  async known(username: string): Promise<PublicUser[]> {
    const all = await this.members.find({ username }).distinct('room');
    // Nobody is told that someone opened a chat with them and has not written yet.
    const mine = await this.rooms
      .find({
        name: { $in: all },
        $or: [{ pair: { $exists: false } }, { lastMessageId: { $ne: null } }],
      })
      .distinct('name');
    const [found, blocked] = await Promise.all([
      this.members.aggregate<{ _id: string }>([
        { $match: { room: { $in: mine }, username: { $ne: username } } },
        {
          $group: {
            _id: '$username',
            direct: {
              $max: { $eq: [{ $substrCP: ['$room', 0, 3] }, DIRECT_PREFIX] },
            },
            groups: { $sum: 1 },
          },
        },
        { $sort: { direct: -1, groups: -1, _id: 1 } },
        { $limit: MAX_KNOWN },
      ]),
      this.direct.blockedBy(username),
    ]);
    const names = found
      .map(({ _id }) => _id)
      .filter((name) => !blocked.some((user) => user.username === name));
    const people = await this.users.publicOf(names);
    return names.flatMap((name) => people.get(name) ?? []);
  }

  /** Groups that both of them are in, which both can see anyway. */
  async inCommon(one: string, other: string) {
    const mine = await this.members.find({ username: one }).distinct('room');
    const both = await this.members
      .find({ username: other, room: { $in: mine } })
      .distinct('room');
    const groups = await this.rooms
      .find({ name: { $in: both.filter((name) => !isDirect(name)) } })
      .sort({ lastMessageId: -1 });
    return groups
      .filter((group) => !group.closing)
      .map((group) => ({
        name: group.name,
        title: titleOf(group),
        icon: group.icon,
        picture: group.picture ?? null,
      }));
  }

  /** Chats that were muted for some hours tell people about messages again. */
  async endQuiet() {
    const over = await this.members.find({ quietUntil: { $lte: new Date() } });
    for (const { _id, username, quietUntil, notifyAfter } of over) {
      // Not when it was changed in this very moment.
      const { modifiedCount } = await this.members.updateOne(
        { _id, quietUntil },
        {
          $set: { notify: notifyAfter ?? 'all' },
          $unset: { quietUntil: 1, notifyAfter: 1 },
        },
      );
      if (modifiedCount) this.live.toUser(username, 'rooms');
    }
  }

  // ---- Invitations ----

  /** The secret of the invitation link. `renew` makes the old link stop working. */
  async inviteCode(room: string, actor: string, renew = false) {
    await this.need(room, actor, 'admin');
    const found = await this.rooms
      .findOne({ name: room })
      .select('+inviteCode');
    if (found?.inviteCode && !renew) return { code: found.inviteCode };
    const code = randomBytes(16).toString('base64url');
    await this.rooms.updateOne({ name: room }, { $set: { inviteCode: code } });
    return { code };
  }

  async invite(room: string, actor: string, username: string) {
    const isPrivate = await this.rooms.exists({
      name: room,
      visibility: 'private',
    });
    await this.need(room, actor, isPrivate ? 'admin' : 'member');
    this.inviteLimit.check(
      actor,
      'You are sending many invitations. Wait a few minutes.',
    );
    username = (await this.users.byUsername(username)).username;
    if (await this.members.exists({ room, username })) {
      throw new ConflictException('They are already in this group');
    }
    if (await this.bans.exists({ room, username })) {
      throw new ConflictException(
        'This person is banned. First allow them again in the group settings',
      );
    }
    if (await this.direct.isBlocked(username, actor)) {
      throw new ForbiddenException('They do not accept invitations from you');
    }
    await this.notifications.invite(username, room, actor);
  }

  // ---- Reading ----

  roomsOf(username: string) {
    return this.members.find({ username });
  }

  /** Someone who neither turned the chat off nor put it aside. */
  async isListening(room: string, username: string): Promise<boolean> {
    return !!(await this.members.exists({
      room,
      username,
      notify: { $ne: 'off' },
      archived: { $ne: true },
    }));
  }

  /** As `me` may see it. */
  async list(room: string, me: string): Promise<MemberView[]> {
    const members = await this.members.find({ room });
    const people = await this.users.publicOf(members.map((m) => m.username));
    const online = new Set(
      (await this.users.hides('online', me)) ? [] : this.live.presence.in(room),
    );
    return members
      .filter((member) => people.has(member.username))
      .map((member) => ({
        user: people.get(member.username)!,
        role: member.role,
        mutedUntil: mutedUntil(member)?.toISOString() ?? null,
        online: online.has(member.username),
      }));
  }

  /** Members among these names, whatever their capital letters. */
  async among(room: string, usernames: string[]): Promise<MemberDocument[]> {
    if (!usernames.length) return [];
    const people = await this.users.publicOf(usernames);
    return this.members.find({ room, username: { $in: [...people.keys()] } });
  }

  async staffOf(room: string): Promise<string[]> {
    const staff = await this.members.find({ room, role: { $ne: 'member' } });
    return staff.map((member) => member.username);
  }

  /** Something to do when someone is not in a group any more. */
  whenGone(act: (room: string, username: string) => Promise<void>) {
    this.onGone.push(act);
  }

  /** Takes someone out, in the database first and then on all their devices. */
  async remove(
    room: string,
    username: string,
    reason: 'left' | 'removed' | 'banned',
  ): Promise<boolean> {
    const member = await this.members.findOneAndDelete({
      room,
      username,
      role: { $ne: 'owner' },
    });
    if (!member) return false;
    const until = mutedUntil(member);
    if (until) {
      await this.mutes.updateOne(
        { room, username },
        { $set: { until } },
        { upsert: true },
      );
    }
    await this.rooms.updateOne({ name: room }, { $inc: { memberCount: -1 } });
    await this.notifications.forgetRoom(room, username);
    await this.reminders.forgetRoom(room, username);
    this.live.toViewers(room, 'member:left', { room, username });
    await this.live.drop(username, room, reason);
    for (const act of this.onGone) await act(room, username);
    this.live.publicRoomsChanged();
    return true;
  }

  /** Shows a new member to the others and starts their live updates. */
  async welcome(member: MemberDocument) {
    this.live.subscribe(member.username, member.room);
    this.live.showOnline(member.room, member.username);
    await this.announce(member);
  }

  private async announce(member: MemberDocument): Promise<MemberView> {
    const { room, username } = member;
    const people = await this.users.publicOf([username]);
    const view: MemberView = {
      user: people.get(username)!,
      role: member.role,
      mutedUntil: mutedUntil(member)?.toISOString() ?? null,
      online: this.live.presence.in(room).includes(username),
    };
    this.live.showMember(room, view);
    // Their own role or mute shows in their room list data.
    this.live.toUser(username, 'rooms');
    return view;
  }
}

const tooManyLists = () =>
  new BadRequestException(
    `You can have up to ${MAX_LISTS} lists. Delete one first`,
  );
