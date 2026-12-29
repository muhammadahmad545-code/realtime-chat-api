import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter, Types } from 'mongoose';
import { isDuplicateKey } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { LiveService } from '../live/live.service';
import { PushService } from '../push/push.service';
import { MembersService, NO_ROOM } from '../rooms/members.service';
import { isDirect, Room, titleOf } from '../rooms/rooms.schemas';
import { toPublicUser, UsersService } from '../users/users.service';
import { SiteReport } from './site-report.schema';

const SHOWN = 100;
/** One person cannot bury what others report. */
const OPEN_FROM_ONE = 20;

/** What people tell the owner of the website about others and about groups. */
@Injectable()
export class SiteReportsService implements OnModuleInit {
  private readonly limit = new RateLimiter(5, 10 * 60_000);

  constructor(
    @InjectModel(SiteReport.name) private readonly reports: Model<SiteReport>,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    private readonly users: UsersService,
    private readonly members: MembersService,
    private readonly live: LiveService,
    private readonly push: PushService,
  ) {}

  async onModuleInit() {
    await this.reports.init();
  }

  async reportPerson(from: string, username: string, reason?: string) {
    const user = await this.users.byUsername(username);
    if (user.username === from) {
      throw new BadRequestException('You cannot report yourself');
    }
    // They would read it themselves, with the name of whoever wrote it.
    if (this.users.isSiteOwner(user.username)) {
      throw new BadRequestException(
        'This person reads the reports themselves, so you cannot report them. You can block them',
      );
    }
    const { name } = toPublicUser(user);
    await this.add(
      { kind: 'person', about: user.username, from, reason },
      name,
    );
  }

  /** One that everyone can find, or that they are in. */
  async reportGroup(from: string, name: string, reason?: string) {
    if (isDirect(name)) throw new NotFoundException(NO_ROOM);
    const room = await this.rooms.findOne({ name, closing: { $ne: true } });
    if (room?.visibility !== 'public') await this.members.need(name, from);
    if (!room) throw new NotFoundException(NO_ROOM);
    await this.add({ kind: 'group', about: name, from, reason }, titleOf(room));
  }

  private async add(
    report: Pick<SiteReport, 'kind' | 'about' | 'from'> & { reason?: string },
    title: string,
  ) {
    const owner = await this.users.siteOwner();
    if (!owner) {
      throw new BadRequestException('Nobody looks at reports on this website');
    }
    this.limit.check(
      report.from,
      'You are reporting a lot. Wait a few minutes.',
    );
    if (
      (await this.reports.countDocuments({ from: report.from })) >=
      OPEN_FROM_ONE
    ) {
      throw new BadRequestException(
        `${OPEN_FROM_ONE} of your reports are still waiting. You can report more when they were looked at`,
      );
    }
    try {
      await this.reports.create(report);
    } catch (error) {
      // They told it before.
      if (isDuplicateKey(error)) return;
      throw error;
    }
    this.live.toUser(owner, 'site', { reported: title });
    this.push.tell([owner], {
      title: `Report about ${title}`,
      body: report.reason || 'Open the owner tools to look at it',
      tag: `site:${report.kind}:${report.about}`,
      url: '/owner',
    });
  }

  count() {
    return this.reports.countDocuments();
  }

  /** The newest first, with what the person or group is called now. */
  async list() {
    const found = await this.reports
      .find()
      .sort({ createdAt: -1 })
      .limit(SHOWN);
    const aboutOf = (kind: SiteReport['kind']) =>
      found.filter((one) => one.kind === kind).map((one) => one.about);
    const [people, rooms] = await Promise.all([
      this.users.publicOf([
        ...aboutOf('person'),
        ...found.map((report) => report.from),
      ]),
      this.rooms.find({ name: { $in: aboutOf('group') } }),
    ]);
    const groups = new Map(rooms.map((room) => [room.name, room]));
    return found.map(({ id, kind, about, from, reason, createdAt }) => {
      const group = kind === 'group' ? groups.get(about) : undefined;
      return {
        _id: id,
        kind,
        about,
        name:
          (group
            ? titleOf(group)
            : kind === 'person' && people.get(about)?.name) || about,
        description: group?.description ?? '',
        members: group?.memberCount ?? null,
        isPublic: group?.visibility === 'public',
        // Names are not unique, so the username goes with it.
        from,
        fromName: people.get(from)?.name ?? from,
        reason,
        createdAt: createdAt.toISOString(),
      };
    });
  }

  async close(id: string) {
    await this.reports.deleteOne({ _id: new Types.ObjectId(id) });
    await this.tellOwner();
  }

  /** It is dealt with, or gone. */
  async closeAbout(kind: SiteReport['kind'], about: string) {
    await this.forget({ kind, about });
  }

  async forgetPerson(username: string) {
    await this.forget({
      $or: [{ kind: 'person', about: username }, { from: username }],
    });
  }

  private async forget(which: QueryFilter<SiteReport>) {
    const { deletedCount } = await this.reports.deleteMany(which);
    if (deletedCount) await this.tellOwner();
  }

  /** Their other pages show the change too. */
  async tellOwner() {
    const owner = await this.users.siteOwner();
    if (owner) this.live.toUser(owner, 'site');
  }
}
