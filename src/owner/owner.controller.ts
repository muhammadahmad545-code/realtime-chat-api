import {
  applyDecorators,
  Body,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ConfirmDto } from '../auth/auth.dto';
import { CurrentUser, ForSignedIn, Me, usernameOf } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { LimitAttempts } from '../auth/limit-attempts';
import { IdDto } from '../common/rules';
import { ReportDto, RoomDto, UsernameDto } from '../rooms/rooms.dto';
import { UserDocument } from '../users/user.schema';
import { UsersService } from '../users/users.service';
import { FindPeopleDto } from './owner.dto';
import { OwnerService } from './owner.service';
import { SiteReportsService } from './site-reports.service';

@Injectable()
export class OwnerGuard implements CanActivate {
  constructor(private readonly users: UsersService) {}

  canActivate(context: ExecutionContext) {
    if (this.users.isSiteOwner(usernameOf(context))) return true;
    throw new ForbiddenException('Only the owner of this website can do this');
  }
}
/** After the sign-in is checked, which says who it is. */
const ForSiteOwner = () =>
  applyDecorators(ForSignedIn(), UseGuards(OwnerGuard));

/** For everybody: whether there is somebody to tell, and telling them. */
@ApiTags('Owner of the website')
@Controller()
@ForSignedIn()
export class SiteController {
  constructor(
    private readonly users: UsersService,
    private readonly reports: SiteReportsService,
  ) {}

  @Get('site')
  @ApiOperation({
    summary: 'Does somebody look at reports, and is it you?',
    description: 'The owner also gets the number of open reports.',
  })
  async site(@Me() me: string) {
    const owner = this.users.isSiteOwner(me);
    return {
      owner,
      takesReports: !!(await this.users.siteOwner()),
      open: owner ? await this.reports.count() : 0,
    };
  }

  @Post('users/:username/report')
  @HttpCode(204)
  @ApiOperation({ summary: 'Report a person to the owner of the website' })
  reportPerson(
    @Me() me: string,
    @Param() { username }: UsernameDto,
    @Body() { reason }: ReportDto,
  ) {
    return this.reports.reportPerson(me, username, reason);
  }

  @Post('rooms/:room/report')
  @HttpCode(204)
  @ApiOperation({ summary: 'Report a group to the owner of the website' })
  reportGroup(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Body() { reason }: ReportDto,
  ) {
    return this.reports.reportGroup(me, room, reason);
  }
}

@ApiTags('Owner of the website')
@Controller('owner')
@ForSiteOwner()
export class OwnerController {
  constructor(
    private readonly owner: OwnerService,
    private readonly reports: SiteReportsService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'How many people and groups there are' })
  numbers() {
    return this.owner.numbers();
  }

  @Get('reports')
  @ApiOperation({ summary: 'Reported people and groups' })
  list() {
    return this.reports.list();
  }

  @Delete('reports/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Close a report' })
  close(@Param() { id }: IdDto) {
    return this.reports.close(id);
  }

  @Get('people')
  @ApiOperation({ summary: 'Find accounts, the newest first' })
  people(@Query() { q, locked }: FindPeopleDto) {
    return this.owner.people(q ?? '', locked === 'true');
  }

  @Put('locked/:username')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Lock an account',
    description: 'They are signed out everywhere and cannot sign in.',
  })
  lock(@CurrentUser() me: UserDocument, @Param() { username }: UsernameDto) {
    return this.owner.lock(me, username);
  }

  @Delete('locked/:username')
  @HttpCode(204)
  @ApiOperation({ summary: 'Let them sign in again' })
  unlock(@Param() { username }: UsernameDto) {
    return this.owner.unlock(username);
  }

  @Post('people/:username/delete')
  @HttpCode(204)
  @LimitAttempts()
  @ApiOperation({
    summary: 'Delete an account for good',
    description: 'Needs your own password. Works like deleting your account.',
  })
  async removePerson(
    @CurrentUser() me: UserDocument,
    @Param() { username }: UsernameDto,
    @Body() { password }: ConfirmDto,
  ) {
    await this.auth.confirm(me, password);
    await this.owner.removePerson(me, username);
  }

  @Delete('groups/:room')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a group for everyone' })
  removeGroup(@Param() { room }: RoomDto) {
    return this.owner.removeGroup(room);
  }
}
