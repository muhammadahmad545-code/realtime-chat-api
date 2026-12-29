import { Injectable } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { CallsService } from '../calls/calls.service';
import { RemovalService } from '../chat/removal.service';
import { DirectService } from '../direct/direct.service';
import { LaterService } from '../later/later.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MembersService } from '../rooms/members.service';
import { SiteReportsService } from '../owner/site-reports.service';
import { ReportsService } from '../rooms/reports.service';
import { RoomsService } from '../rooms/rooms.service';
import { StatusesService } from '../statuses/statuses.service';
import { UserDocument } from '../users/user.schema';
import { toProfile, UsersService } from '../users/users.service';

/** What touches everything of one person: a new look, blocking someone, and leaving. */
@Injectable()
export class AccountService {
  constructor(
    private readonly users: UsersService,
    private readonly auth: AuthService,
    private readonly rooms: RoomsService,
    private readonly members: MembersService,
    private readonly removal: RemovalService,
    private readonly reports: ReportsService,
    private readonly siteReports: SiteReportsService,
    private readonly notifications: NotificationsService,
    private readonly direct: DirectService,
    private readonly later: LaterService,
    private readonly calls: CallsService,
    private readonly statuses: StatusesService,
    private readonly live: LiveService,
  ) {}

  async block(me: string, username: string) {
    const blocked = await this.direct.block(me, username);
    await this.calls.endOf(me, blocked);
    await this.notifications.forgetInvitesFrom(blocked, me);
    this.statuses.refresh(me, blocked);
  }

  /** They are out at once. What they wrote stays, but nothing new appears by itself. */
  async lock(user: UserDocument) {
    const { username } = user;
    // First, so that nobody can sign in or connect in the meantime.
    await this.users.setLocked(user.id, true);
    await this.cutOff(user);
    await this.statuses.forgetPerson(username);
    await this.later.forgetPerson(username);
  }

  private async cutOff({ id, username }: UserDocument) {
    await this.auth.endSessions(id);
    this.live.endPerson(username);
    await this.calls.endOf(username);
  }

  /** For good, with everything that is only theirs. */
  async remove(user: UserDocument) {
    const { username } = user;
    // First: nobody may sign in or connect in the meantime and still be there afterwards.
    await this.users.setLeaving(user.id, true);
    try {
      await this.forget(user);
    } catch (error) {
      await this.users.setLeaving(user.id, false);
      throw error;
    }
    this.live.endPerson(username);
  }

  private async forget(user: UserDocument) {
    const { username } = user;
    await this.cutOff(user);
    await this.statuses.forgetPerson(username);
    await this.later.forgetPerson(username);
    const rooms = await this.members.roomsOf(username);
    await this.rooms.forgetPerson(username);
    await this.removal.forgetPerson(username);
    await this.reports.forgetPerson(username);
    await this.siteReports.forgetPerson(username);
    // Their name was in many messages, votes and bills.
    for (const { room } of rooms) {
      this.live.toMembers(room, 'messages:changed', { room });
    }
    await this.notifications.forgetPerson(username);
    await this.auth.removeAvatar(user);
    // Last: when something fails before, they can sign in and try again.
    await this.users.remove(user);
  }

  /** Everyone who shares a room with them sees the change straight away. */
  async show(user: UserDocument) {
    const profile = toProfile(user);
    const rooms = await this.members.roomsOf(user.username);
    this.live.toUserAndRooms(
      user.username,
      rooms.map((member) => member.room),
      'profile',
      profile,
    );
    return profile;
  }
}
