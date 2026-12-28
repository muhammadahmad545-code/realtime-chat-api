import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { LimitAttempts } from '../auth/auth.controller';
import { ConfirmDto } from '../auth/auth.dto';
import { AuthGuard, CurrentUser, Me } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { needFile, PictureBody, PictureUpload } from '../chat/chat.controller';
import { RemovalService } from '../chat/removal.service';
import { ReportsService } from '../rooms/reports.service';
import { SearchLimit } from '../common/rate-limiter';
import { DirectService } from '../direct/direct.service';
import { CallsService } from '../calls/calls.service';
import { StatusesService } from '../statuses/statuses.service';
import { LaterService } from '../later/later.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MembersService } from '../rooms/members.service';
import { ListOfChatsDto, UsernameDto } from '../rooms/rooms.dto';
import { RoomsService } from '../rooms/rooms.service';
import { UserDocument } from '../users/user.schema';
import { PrivacyDto, ProfileDto, SearchDto } from '../users/users.dto';
import { privacyOf, toProfile, UsersService } from '../users/users.service';

/** Your own profile, other people's profiles, and leaving for good. */
@ApiTags('People')
@ApiBearerAuth()
@Controller('users')
@UseGuards(ThrottlerGuard, AuthGuard)
export class AccountController {
  private readonly searches = new SearchLimit();

  constructor(
    private readonly users: UsersService,
    private readonly auth: AuthService,
    private readonly rooms: RoomsService,
    private readonly members: MembersService,
    private readonly removal: RemovalService,
    private readonly reports: ReportsService,
    private readonly notifications: NotificationsService,
    private readonly live: LiveService,
    private readonly direct: DirectService,
    private readonly later: LaterService,
    private readonly calls: CallsService,
    private readonly statuses: StatusesService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Find people by name' })
  search(@Me() me: string, @Query() { q }: SearchDto) {
    this.searches.check(me);
    return this.users.search(q ?? '');
  }

  @Get(':username')
  @ApiOperation({
    summary: 'Someone’s profile, and the groups you are both in',
  })
  async profile(@Me() me: string, @Param() { username }: UsernameDto) {
    const user = await this.users.byUsername(username);
    const [blocked, groups] = await Promise.all([
      this.direct.isBlocked(me, user.username),
      user.username === me ? [] : this.members.inCommon(me, user.username),
    ]);
    return { ...toProfile(user), blocked, groups };
  }

  @Get('me/known')
  @ApiOperation({
    summary: 'People you write with or share a group with, the closest first',
  })
  known(@Me() me: string) {
    return this.members.known(me);
  }

  @Get('me/blocked')
  @ApiOperation({ summary: 'People you blocked' })
  blocked(@Me() me: string) {
    return this.direct.blockedBy(me);
  }

  @Put('me/blocked/:username')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Block someone',
    description:
      'Neither of you can send the other direct messages, and they cannot invite you.',
  })
  async block(@Me() me: string, @Param() { username }: UsernameDto) {
    const blocked = await this.direct.block(me, username);
    await this.calls.endOf(me, blocked);
    await this.notifications.forgetInvitesFrom(blocked, me);
    this.statuses.refresh(me, blocked);
  }

  @Delete('me/blocked/:username')
  @HttpCode(204)
  @ApiOperation({ summary: 'Unblock someone' })
  async unblock(@Me() me: string, @Param() { username }: UsernameDto) {
    this.statuses.refresh(me, await this.direct.unblock(me, username));
  }

  @Put('me/lists')
  @HttpCode(204)
  @ApiOperation({ summary: 'Make, change or delete a list of your chats' })
  async setList(@Me() me: string, @Body() dto: ListOfChatsDto) {
    await this.members.setList(me, dto);
  }

  @Get('me/privacy')
  @ApiOperation({ summary: 'What others see of you' })
  privacy(@CurrentUser() user: UserDocument) {
    return privacyOf(user);
  }

  @Patch('me/privacy')
  @ApiOperation({
    summary: 'Choose what others see of you',
    description: 'What you do not show, you do not see of others either.',
  })
  async setPrivacy(@CurrentUser() user: UserDocument, @Body() dto: PrivacyDto) {
    const now = await this.users.setPrivacy(user.id, dto);
    this.live.reconnect(user.username, !now.showOnline);
    return now;
  }

  @Patch('me')
  @ApiOperation({ summary: 'Change your name, status or description' })
  async change(@CurrentUser() user: UserDocument, @Body() dto: ProfileDto) {
    return this.show(await this.users.update(user.id, dto));
  }

  @Put('me/avatar')
  @PictureUpload()
  @PictureBody()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Change your profile picture' })
  async setAvatar(
    @CurrentUser() user: UserDocument,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    user.avatar = await this.auth.changeAvatar(user, needFile(file));
    return this.show(user);
  }

  @Delete('me/avatar')
  @ApiOperation({ summary: 'Remove your profile picture' })
  async removeAvatar(@CurrentUser() user: UserDocument) {
    await this.auth.removeAvatar(user);
    user.avatar = undefined;
    return this.show(user);
  }

  @Post('me/delete')
  @HttpCode(204)
  @LimitAttempts()
  @ApiOperation({
    summary: 'Delete your account',
    description:
      'Your messages stay as "Deleted account". Groups you own go to the most senior member, or are deleted when nobody else is in them.',
  })
  async remove(
    @CurrentUser() user: UserDocument,
    @Body() { password }: ConfirmDto,
  ) {
    await this.auth.confirm(user, password);
    const { username } = user;
    // First: someone who signs in or connects in the meantime would still be there when
    // another person takes the name.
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
    await this.auth.endSessions(user.id);
    this.live.endPerson(username);
    await this.calls.endOf(username);
    await this.statuses.forgetPerson(username);
    await this.later.forgetPerson(username);
    const rooms = await this.members.roomsOf(username);
    await this.rooms.forgetPerson(username);
    await this.removal.forgetPerson(username);
    await this.reports.forgetPerson(username);
    // Their name was in many messages, votes and bills.
    for (const { room } of rooms) {
      this.live.toMembers(room, 'messages:changed', { room });
    }
    await this.notifications.forgetPerson(username);
    await this.auth.removeAvatar(user);
    // Last: until now nobody else could take the name and with it the messages.
    await this.users.remove(user.id);
  }

  /** Everyone who shares a room with them sees the change straight away. */
  private async show(user: UserDocument) {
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
