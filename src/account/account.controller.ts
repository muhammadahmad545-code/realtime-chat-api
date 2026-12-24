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
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { LimitAttempts } from '../auth/auth.controller';
import { ConfirmDto } from '../auth/auth.dto';
import { AuthGuard, CurrentUser } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import {
  LimitUploads,
  needFile,
  PictureBody,
  PictureUpload,
} from '../chat/chat.controller';
import { ChatService } from '../chat/chat.service';
import { LiveService } from '../live/live.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MembersService } from '../rooms/members.service';
import { UsernameDto } from '../rooms/rooms.dto';
import { RoomsService } from '../rooms/rooms.service';
import { UserDocument } from '../users/user.schema';
import { ProfileDto, SearchDto } from '../users/users.dto';
import { toProfile, UsersService } from '../users/users.service';

/** Your own profile, other people's profiles, and leaving for good. */
@ApiTags('People')
@ApiBearerAuth()
@Controller('users')
@UseGuards(ThrottlerGuard, AuthGuard)
export class AccountController {
  constructor(
    private readonly users: UsersService,
    private readonly auth: AuthService,
    private readonly rooms: RoomsService,
    private readonly members: MembersService,
    private readonly chat: ChatService,
    private readonly notifications: NotificationsService,
    private readonly live: LiveService,
  ) {}

  @Get()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @ApiOperation({ summary: 'Find people by name' })
  search(@Query() { q }: SearchDto) {
    return this.users.search(q ?? '');
  }

  @Get(':username')
  @ApiOperation({ summary: 'Someone’s profile' })
  async profile(@Param() { username }: UsernameDto) {
    return toProfile(await this.users.byUsername(username));
  }

  @Patch('me')
  @ApiOperation({ summary: 'Change your name, status or description' })
  async change(@CurrentUser() user: UserDocument, @Body() dto: ProfileDto) {
    return this.show(await this.users.update(user.id, dto));
  }

  @Put('me/avatar')
  @LimitUploads()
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
      'Your messages stay as "Deleted account". Rooms you own go to the most senior member, or are deleted when nobody else is in them.',
  })
  async remove(
    @CurrentUser() user: UserDocument,
    @Body() { password }: ConfirmDto,
  ) {
    await this.auth.confirm(user, password);
    const { username } = user;
    await this.auth.endSessions(user.id);
    await this.rooms.forgetPerson(username);
    await this.chat.forgetPerson(username);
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
