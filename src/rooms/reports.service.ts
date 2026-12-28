import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { whatItSays } from '../chat/chat.schemas';
import { MessageStore } from '../chat/message-store';
import { isDuplicateKey } from '../common/mongo';
import { RateLimiter } from '../common/rate-limiter';
import { DirectService } from '../direct/direct.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MembersService } from './members.service';
import { isDirect, Report } from './rooms.schemas';

/** Someone reported for their own message only sees it when nobody else is there to help. */
const mayHandle = (
  username: string,
  report: { author: string; from: string },
  staff: string[],
) =>
  username !== report.author ||
  !staff.some((name) => name !== username && name !== report.from);

/** Messages that members showed to the people who run the group. */
@Injectable()
export class ReportsService implements OnModuleInit {
  private readonly reportLimit = new RateLimiter(10, 10 * 60_000);

  constructor(
    @InjectModel(Report.name) private readonly reports: Model<Report>,
    private readonly store: MessageStore,
    private readonly members: MembersService,
    private readonly direct: DirectService,
    private readonly notifications: NotificationsService,
    private readonly live: LiveService,
  ) {}

  async onModuleInit() {
    await this.reports.init();
  }

  /** Shows a message to the people who run the room. */
  async report(username: string, id: string, reason = '') {
    const message = await this.store.find(username, id);
    if (isDirect(message.room)) {
      throw new BadRequestException(
        'This chat has no admins. You can block this person instead',
      );
    }
    if (message.sender === username) {
      throw new BadRequestException('You can delete your own message instead');
    }
    this.reportLimit.check(
      username,
      'You are reporting many messages. Wait a few minutes.',
    );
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

  async forgetRoom(room: string) {
    await this.reports.deleteMany({ room });
  }

  async forgetPerson(username: string) {
    await this.reports.deleteMany({
      $or: [{ from: username }, { author: username }],
    });
  }
}
