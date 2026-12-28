import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AboutStatus, Message } from '../chat/chat.schemas';
import { RateLimiter } from '../common/rate-limiter';
import { StorageService } from '../common/storage.service';
import { DirectService } from '../direct/direct.service';
import { ImagesService } from '../images/images.service';
import { LiveService } from '../live/live.service';
import { DIRECT_NAME, Member } from '../rooms/rooms.schemas';
import { NOBODY, PublicUser, UsersService } from '../users/users.service';
import { Status, StatusDocument } from './status.schema';
import type { NewStatusDto } from './statuses.controller';

const LASTS_MS = 24 * 60 * 60_000;
const MAX_AT_ONCE = 20;
const AT_ONCE = 100;
const QUOTE_LENGTH = 140;

export interface StatusView {
  _id: string;
  text: string;
  colour: string;
  image: { id: string; width?: number; height?: number } | null;
  createdAt: string;
  expiresAt: string;
  seen: boolean;
  /** Only of your own: who has looked at it, the last one first. */
  seenBy: { user: PublicUser; at: string }[] | null;
}
export interface PersonStatuses {
  user: PublicUser;
  mine: boolean;
  /** The oldest first. */
  items: StatusView[];
}

/**
 * A status is for the people its owner has written to. A stranger who writes first does
 * not get to see anything that way.
 */
@Injectable()
export class StatusesService implements OnModuleInit {
  private readonly addLimit = new RateLimiter(10, 60_000);

  constructor(
    @InjectModel(Status.name) private readonly statuses: Model<Status>,
    @InjectModel(Member.name) private readonly members: Model<Member>,
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    private readonly direct: DirectService,
    private readonly users: UsersService,
    private readonly images: ImagesService,
    private readonly storage: StorageService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.statuses.init();
  }

  async all(me: string): Promise<PersonStatuses[]> {
    const owners = [me, ...(await this.partners(me, 'them')).values()];
    const found = await this.statuses
      .find({ username: { $in: owners }, ...current() })
      .sort({ _id: 1 });
    const people = await this.users.publicOf([
      ...found.map((status) => status.username),
      ...found.flatMap((status) =>
        status.username === me ? status.seenBy.map((v) => v.username) : [],
      ),
    ]);
    // Whoever does not show what they read is left out, and does not see it of others.
    const hiding = await this.users.hiding('reading', [me, ...people.keys()]);
    const seers = new Map(
      [...people].filter(([name]) => !hiding.has(me) && !hiding.has(name)),
    );
    const byOwner = new Map<string, StatusDocument[]>();
    for (const status of found) {
      const { username } = status;
      byOwner.set(username, [...(byOwner.get(username) ?? []), status]);
    }
    const newest = (items: StatusView[]) => items[items.length - 1].createdAt;
    return [...byOwner]
      .flatMap(([username, items]) => {
        const user = people.get(username);
        const mine = username === me;
        return user
          ? { user, mine, items: items.map((s) => view(s, me, seers)) }
          : [];
      })
      .sort(
        (a, b) =>
          Number(b.mine) - Number(a.mine) ||
          newest(b.items).localeCompare(newest(a.items)),
      );
  }

  async add(me: string, dto: NewStatusDto) {
    const { text = '', colour = '', imageId } = dto;
    if (!text && !imageId) {
      throw new BadRequestException('Write something or add a picture');
    }
    if (!this.addLimit.allow(me)) {
      throw new HttpException(
        'You are adding too many. Wait a minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const now = await this.statuses.countDocuments({
      username: me,
      ...current(),
    });
    if (now >= MAX_AT_ONCE) {
      throw new BadRequestException(
        `You can have up to ${MAX_AT_ONCE} at once. Delete one first`,
      );
    }
    await this.storage.needRoomForText();
    if (imageId && !(await this.images.claim(imageId, me))) {
      throw new BadRequestException('Please add the picture again');
    }
    const createdAt = new Date();
    await this.statuses.create({
      username: me,
      text,
      colour,
      image: imageId
        ? { id: imageId, width: dto.imageWidth, height: dto.imageHeight }
        : undefined,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + LASTS_MS),
    });
    await this.changed(me);
  }

  async remove(me: string, id: string) {
    const status = await this.statuses.findOneAndDelete({
      _id: new Types.ObjectId(id),
      username: me,
    });
    if (!status) throw gone();
    await this.images.remove(filesOf([status]));
    await this.changed(me);
  }

  async see(me: string, id: string) {
    const { _id, username } = await this.visible(me, id);
    if (username === me) return;
    const { modifiedCount } = await this.statuses.updateOne(
      { _id, 'seenBy.username': { $ne: me } },
      {
        $push: {
          seenBy: { $each: [{ username: me, at: new Date() }], $position: 0 },
        },
      },
    );
    if (!modifiedCount) return;
    this.live.toUser(username, 'statuses');
    // Their other devices.
    this.live.toUser(me, 'statuses');
  }

  /** What a message that answers a status says about it. */
  async quote(me: string, room: string, id: string): Promise<AboutStatus> {
    const status = await this.visible(me, id);
    if (
      status.username === me ||
      (await this.direct.otherIn(room, me)) !== status.username
    ) {
      throw new BadRequestException(
        'A status is answered in your conversation with its owner',
      );
    }
    return {
      text: status.text.slice(0, QUOTE_LENGTH),
      hasImage: !!status.image,
    };
  }

  /** From now on the other person sees the status of this one. */
  async wrote(username: string, room: string) {
    const { modifiedCount } = await this.members.updateOne(
      { room, username, wrote: { $ne: true } },
      { $set: { wrote: true } },
    );
    if (!modifiedCount) return;
    if (await this.statuses.exists({ username, ...current() })) {
      const other = await this.direct.otherIn(room, username);
      this.live.toUser(other, 'statuses');
    }
  }

  /** After blocking or unblocking, neither may see an old list. */
  refresh(...people: string[]) {
    for (const person of people) this.live.toUser(person, 'statuses');
  }

  async removeExpired() {
    for (;;) {
      const over = await this.statuses
        .find({ expiresAt: { $lte: new Date() } })
        .limit(AT_ONCE);
      if (!over.length) return;
      await this.statuses.deleteMany({ _id: { $in: over.map((s) => s._id) } });
      await this.images.remove(filesOf(over));
      for (const owner of new Set(over.map((status) => status.username))) {
        await this.changed(owner);
      }
    }
  }

  async forgetPerson(username: string) {
    const audience = await this.partners(username, 'me');
    const mine = await this.statuses.find({ username });
    await this.statuses.deleteMany({ username });
    await this.images.remove(filesOf(mine));
    await this.statuses.updateMany(
      { 'seenBy.username': username },
      { $pull: { seenBy: { username } } },
    );
    if (mine.length) this.refresh(...audience.values());
  }

  private async visible(me: string, id: string) {
    const status = await this.statuses.findOne({
      _id: new Types.ObjectId(id),
      ...current(),
    });
    if (!status) throw gone();
    if (status.username !== me) {
      const owners = [...(await this.partners(me, 'them')).values()];
      if (!owners.includes(status.username)) throw gone();
    }
    return status;
  }

  private async changed(owner: string) {
    const audience = await this.partners(owner, 'me');
    this.refresh(owner, ...audience.values());
  }

  /**
   * The other person of each conversation in which one side has written: `me` for those who
   * may see mine, `them` for those whose I may see. Without anyone who is blocked.
   */
  private async partners(me: string, writer: 'me' | 'them') {
    const mine = await this.members
      .find({ username: me, room: DIRECT_NAME })
      .select('room');
    const names = mine.map((member) => member.room);
    const quiet = await this.direct.quietAmong(names, me);
    const open = names.filter((name) => !quiet.has(name));
    const sides = await this.members.find({
      room: { $in: open },
      username: writer === 'me' ? me : { $ne: me },
    });
    const partners = new Map<string, string>();
    const others = await this.direct.othersIn(open, me);
    for (const side of sides) {
      const { room, username } = side;
      // Conversations from before this was written down.
      if (side.wrote === undefined) {
        side.wrote = !!(await this.messages.exists({
          room,
          sender: username,
          'call.result': { $exists: false },
        }));
        await this.members.updateOne(
          { _id: side._id, wrote: { $exists: false } },
          { $set: { wrote: side.wrote } },
        );
      }
      const other = others.get(room);
      if (side.wrote && other && other !== me && other !== NOBODY) {
        partners.set(room, other);
      }
    }
    return partners;
  }
}

const current = () => ({ expiresAt: { $gt: new Date() } });

const filesOf = (statuses: Status[]) =>
  statuses.flatMap(({ image }) => image?.id ?? []);

const view = (
  status: StatusDocument,
  me: string,
  people: Map<string, PublicUser>,
): StatusView => {
  const { text, colour, image, createdAt, expiresAt, seenBy } = status;
  const mine = status.username === me;
  return {
    _id: status.id,
    text,
    colour,
    image: image
      ? { id: image.id, width: image.width, height: image.height }
      : null,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    seen: mine || seenBy.some(({ username }) => username === me),
    seenBy: mine
      ? seenBy.flatMap(({ username, at }) => {
          const user = people.get(username);
          return user ? { user, at: at.toISOString() } : [];
        })
      : null,
  };
};

const gone = () => new NotFoundException('This status is no longer available');
