import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AccountService } from '../account/account.service';
import { Message } from '../chat/chat.schemas';
import { StorageService } from '../common/storage.service';
import { NO_ROOM } from '../rooms/members.service';
import { GROUPS, isDirect, Room } from '../rooms/rooms.schemas';
import { RoomsService } from '../rooms/rooms.service';
import { UserDocument } from '../users/user.schema';
import { toPublicUser, UsersService } from '../users/users.service';
import { SiteReportsService } from './site-reports.service';

/** The website says so when there may be more. */
const PEOPLE_SHOWN = 50;

/** What only the owner of the website can do. Nobody can read private chats here. */
@Injectable()
export class OwnerService {
  constructor(
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
    @InjectModel(Message.name) private readonly messages: Model<Message>,
    private readonly users: UsersService,
    private readonly account: AccountService,
    private readonly groups: RoomsService,
    private readonly reports: SiteReportsService,
    private readonly storage: StorageService,
  ) {}

  async numbers() {
    const [people, groups, messages, space] = await Promise.all([
      this.users.count(),
      this.rooms.countDocuments(GROUPS),
      this.messages.estimatedDocumentCount(),
      this.storage.space(),
    ]);
    return { ...people, groups, messages, ...space };
  }

  async people(text: string, locked: boolean) {
    const found = await this.users.forOwner(text, locked, PEOPLE_SHOWN);
    return found.map((user) => ({
      ...toPublicUser(user),
      since: user.createdAt.toISOString(),
      lockedAt: user.lockedAt?.toISOString() ?? null,
    }));
  }

  async lock(me: UserDocument, username: string) {
    const user = await this.someoneElse(me, username);
    await this.account.lock(user);
    // What they reported themselves may be made up.
    await this.reports.forgetPerson(user.username);
    await this.reports.tellOwner();
  }

  async unlock(username: string) {
    const user = await this.users.byUsername(username);
    await this.users.setLocked(user.id, false);
    await this.reports.tellOwner();
  }

  async removePerson(me: UserDocument, username: string) {
    await this.account.remove(await this.someoneElse(me, username));
    await this.reports.tellOwner();
  }

  async removeGroup(name: string) {
    if (isDirect(name) || !(await this.rooms.exists({ name }))) {
      throw new NotFoundException(NO_ROOM);
    }
    await this.groups.erase(name);
    await this.reports.tellOwner();
  }

  private async someoneElse(me: UserDocument, username: string) {
    const user = await this.users.byUsername(username);
    if (user.id === me.id) {
      throw new BadRequestException('You cannot do this to your own account');
    }
    return user;
  }
}
