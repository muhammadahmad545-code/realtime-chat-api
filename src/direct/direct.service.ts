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
import { isDuplicateKey } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { LiveService } from '../live/live.service';
import {
  DIRECT_PREFIX,
  isDirect,
  Member,
  Room,
  RoomDocument,
  titleOf,
} from '../rooms/rooms.schemas';
import { GONE, NOBODY, PublicUser, UsersService } from '../users/users.service';
import { Block } from './block.schema';

/** How a list names the chat that something is from. */
export interface ChatName {
  name: string;
  /** Of a group. */
  title: string;
  person: PublicUser | null;
}

/** Usernames never contain a space. */
const pairOf = (a: string, b: string) => [a, b].sort().join(' ');

/**
 * Conversations between two people, and blocking. A conversation is stored as a private
 * room for two without an owner, so messages, read marks and live updates work the same.
 */
@Injectable()
export class DirectService implements OnModuleInit {
  private readonly startLimit = new RateLimiter(20, 10 * 60_000);

  constructor(
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(Member.name) private readonly members: Model<Member>,
    @InjectModel(Block.name) private readonly blocks: Model<Block>,
    private readonly users: UsersService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.blocks.init();
  }

  /**
   * The conversation with someone. The other person sees it once a message is sent. With
   * your own name it is a place for notes, which nobody else can see.
   */
  async open(me: string, other: string): Promise<{ name: string }> {
    const { username } = await this.users.byUsername(other);
    const pair = pairOf(me, username);
    const known = await this.rooms.findOne({ pair });
    if (known) {
      const { modifiedCount } = await this.members.updateOne(
        { room: known.name, username: me },
        { $unset: { hiddenUpTo: 1 } },
      );
      if (modifiedCount) this.live.toUser(me, 'rooms');
      return { name: known.name };
    }
    if (await this.isBlocked(username, me)) throw refused();
    if (!this.startLimit.allow(me)) {
      throw new HttpException(
        'You are starting many conversations. Wait a few minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const people = [...new Set([me, username])];
    const room = await this.create(pair, [me, username], people.length);
    // Also when both people start at the same moment, each of them is added once.
    await this.members.bulkWrite(
      people.map((person) => ({
        updateOne: {
          filter: { room: room.name, username: person },
          update: {
            $setOnInsert: {
              role: 'member',
              notify: 'all',
              joinedAt: new Date(),
            },
          },
          upsert: true,
        },
      })),
    );
    people.forEach((person) => this.live.subscribe(person, room.name));
    return { name: room.name };
  }

  private async create(pair: string, people: string[], count: number) {
    const _id = new Types.ObjectId();
    try {
      return await this.rooms.create({
        _id,
        name: DIRECT_PREFIX + _id.toString(),
        visibility: 'private',
        capacity: count,
        memberCount: count,
        pair,
        people,
      });
    } catch (error) {
      const twin =
        isDuplicateKey(error) && (await this.rooms.findOne({ pair }));
      if (twin) return twin;
      throw error;
    }
  }

  /**
   * The conversations where nobody may see who is online: nothing was written yet, so the
   * other person does not even know about it, or one of the two blocked the other.
   */
  async quietAmong(names: string[], me: string): Promise<Set<string>> {
    const [rooms, blocks] = await Promise.all([
      this.rooms.find({ name: { $in: names.filter(isDirect) } }),
      this.blocks.find({ $or: [{ by: me }, { username: me }] }),
    ]);
    const blocked = new Set(
      blocks.flatMap(({ by, username }) => [by, username]),
    );
    return new Set(
      rooms
        .filter((room) => !room.lastMessageId || blocked.has(otherOf(room, me)))
        .map((room) => room.name),
    );
  }

  /** After the first message, and after blocking or unblocking. */
  async updateOnline(name: string, me: string) {
    const quiet = await this.quietAmong([name], me);
    for (const { username } of await this.members.find({ room: name })) {
      if (quiet.has(name)) this.live.hideOnline(name, username);
      else this.live.showOnline(name, username);
    }
  }

  /** Takes a conversation off someone's list until the next message. */
  async hide(me: string, name: string) {
    if (!isDirect(name))
      throw new BadRequestException('Leave the group instead');
    const room = await this.rooms.findOne({ name });
    const { matchedCount } = await this.members.updateOne(
      { room: name, username: me },
      { $set: { hiddenUpTo: room?.lastMessageId ?? room?._id } },
    );
    if (!matchedCount) {
      throw new NotFoundException('This conversation does not exist');
    }
    this.live.toUser(me, 'rooms');
  }

  /** Throws when a message cannot be sent, because someone is gone or blocked. */
  async needOpen(name: string, me: string) {
    const other = await this.otherIn(name, me);
    if (other === NOBODY) {
      throw new ForbiddenException('This person deleted their account');
    }
    const blocks = await this.blocks.find({
      $or: [
        { by: me, username: other },
        { by: other, username: me },
      ],
    });
    if (blocks.some((block) => block.by === me)) {
      throw new ForbiddenException('You blocked this person');
    }
    if (blocks.length) throw refused();
  }

  /** The other person in each conversation, by room name. */
  async peopleIn(rooms: RoomDocument[], me: string) {
    const names = new Map(
      rooms
        .filter((room) => room.people)
        .map((room) => [room.name, otherOf(room, me)]),
    );
    const people = await this.users.publicOf([...names.values()]);
    return new Map(
      [...names].map(([room, name]) => {
        const person = people.get(name) ?? GONE;
        return [
          room,
          name === me ? { ...person, name: `${person.name} (you)` } : person,
        ];
      }),
    );
  }

  /** The username of the other person in each conversation. */
  async othersIn(names: string[], me: string): Promise<Map<string, string>> {
    const rooms = await this.rooms.find({ name: { $in: names } });
    return new Map(rooms.map((room) => [room.name, otherOf(room, me)]));
  }

  /** What to call these chats when `me` sees them. */
  async chatsCalled(names: string[], me: string) {
    const rooms = await this.rooms.find({ name: { $in: names } });
    const people = await this.peopleIn(rooms, me);
    const titles = new Map(rooms.map((room) => [room.name, titleOf(room)]));
    return (name: string): ChatName => ({
      name,
      title: titles.get(name) ?? '',
      person: people.get(name) ?? null,
    });
  }

  async titleOf(name: string): Promise<string> {
    const room = await this.rooms.findOne({ name });
    return room ? titleOf(room) : '';
  }

  /** The other person keeps the conversation, with a name nobody can take over. */
  async forgetPersonIn(name: string, username: string) {
    const room = await this.rooms.findOne({ name });
    const people = room?.people?.map((p) => (p === username ? NOBODY : p));
    await this.rooms.updateOne(
      { name },
      { $set: { people }, $unset: { pair: 1 } },
    );
    this.live.toMembers(name, 'room:update', { name, person: GONE });
  }

  async forgetBlocks(username: string) {
    await this.blocks.deleteMany({ $or: [{ by: username }, { username }] });
  }

  // ---- Blocking ----

  async block(me: string, other: string): Promise<string> {
    const { username } = await this.users.byUsername(other);
    if (username === me) {
      throw new BadRequestException('You cannot block yourself');
    }
    await this.blocks.updateOne(
      { by: me, username },
      { $setOnInsert: { createdAt: new Date() } },
      { upsert: true },
    );
    this.live.toUser(me, 'blocked', { username, blocked: true });
    await this.updateOnlineWith(me, username);
    return username;
  }

  async unblock(me: string, other: string): Promise<string> {
    const { username } = await this.users.byUsername(other);
    await this.blocks.deleteOne({ by: me, username });
    this.live.toUser(me, 'blocked', { username, blocked: false });
    await this.updateOnlineWith(me, username);
    return username;
  }

  async blockedBy(me: string): Promise<PublicUser[]> {
    const blocks = await this.blocks.find({ by: me }).sort({ createdAt: -1 });
    const people = await this.users.publicOf(blocks.map((b) => b.username));
    return blocks.flatMap((block) => people.get(block.username) ?? []);
  }

  async isBlocked(by: string, username: string): Promise<boolean> {
    return !!(await this.blocks.exists({ by, username }));
  }

  /** Those among these people who have blocked someone. */
  async whoBlocked(username: string, people: string[]): Promise<Set<string>> {
    const blocks = await this.blocks.find({ username, by: { $in: people } });
    return new Set(blocks.map((block) => block.by));
  }

  private async updateOnlineWith(me: string, other: string) {
    const room = await this.rooms.findOne({ pair: pairOf(me, other) });
    if (room) await this.updateOnline(room.name, me);
  }

  /** Who a conversation is with. In your notes to yourself that is you. */
  async otherIn(name: string, me: string) {
    const room = await this.rooms.findOne({ name });
    return room ? otherOf(room, me) : NOBODY;
  }
}

const otherOf = ({ people }: Room, me: string) =>
  people?.find((name) => name !== me) ?? people?.[0] ?? NOBODY;

const refused = () =>
  new ForbiddenException('This person does not accept messages from you');
