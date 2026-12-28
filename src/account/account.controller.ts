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
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConfirmDto } from '../auth/auth.dto';
import { CurrentUser, ForSignedIn, Me } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { LimitAttempts } from '../auth/limit-attempts';
import { SearchLimit } from '../common/rate-limiter';
import { DirectService } from '../direct/direct.service';
import { needFile, PictureUpload } from '../images/upload';
import { LiveService } from '../live/live.service';
import { MembersService } from '../rooms/members.service';
import { MyChatsService } from '../rooms/my-chats.service';
import { ListOfChatsDto, UsernameDto } from '../rooms/rooms.dto';
import { StatusesService } from '../statuses/statuses.service';
import { UserDocument } from '../users/user.schema';
import { PrivacyDto, ProfileDto, SearchDto } from '../users/users.dto';
import { privacyOf, toProfile, UsersService } from '../users/users.service';
import { AccountService } from './account.service';

/** Your own profile, other people's profiles, and leaving for good. */
@ApiTags('People')
@Controller('users')
@ForSignedIn()
export class AccountController {
  private readonly searches = new SearchLimit();

  constructor(
    private readonly account: AccountService,
    private readonly users: UsersService,
    private readonly auth: AuthService,
    private readonly members: MembersService,
    private readonly myChats: MyChatsService,
    private readonly direct: DirectService,
    private readonly statuses: StatusesService,
    private readonly live: LiveService,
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
    await this.account.block(me, username);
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
    await this.myChats.setList(me, dto);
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
    return this.account.show(await this.users.update(user.id, dto));
  }

  @Put('me/avatar')
  @PictureUpload()
  @ApiOperation({ summary: 'Change your profile picture' })
  async setAvatar(
    @CurrentUser() user: UserDocument,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    user.avatar = await this.auth.changeAvatar(user, needFile(file));
    return this.account.show(user);
  }

  @Delete('me/avatar')
  @ApiOperation({ summary: 'Remove your profile picture' })
  async removeAvatar(@CurrentUser() user: UserDocument) {
    await this.auth.removeAvatar(user);
    user.avatar = undefined;
    return this.account.show(user);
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
    await this.account.remove(user);
  }
}
