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
import { AuthGuard, Me } from '../auth/auth.guard';
import { needFile, PictureBody, PictureUpload } from '../chat/chat.controller';
import { ReadingService } from '../chat/reading.service';
import { RemovalService } from '../chat/removal.service';
import { ReportsService } from './reports.service';
import { SearchMessagesDto, SharedDto } from '../chat/dto/chat.dto';
import { SearchLimit } from '../common/rate-limiter';
import { NotificationsService } from '../notifications/notifications.service';
import { SearchDto } from '../users/users.dto';
import { MembersService } from './members.service';
import {
  ChangeMemberDto,
  ChangeRoomDto,
  CreateRoomDto,
  InviteCodeDto,
  MyRoomDto,
  MyRoomsDto,
  RemoveMemberDto,
  RoomDto,
  RoomMemberDto,
  RoomReportDto,
  TimerDto,
  UsernameDto,
} from './rooms.dto';
import { RoomsService } from './rooms.service';

@ApiTags('Groups and chats')
@ApiBearerAuth()
@Controller()
@UseGuards(ThrottlerGuard, AuthGuard)
export class RoomsController {
  private readonly searches = new SearchLimit();

  constructor(
    private readonly rooms: RoomsService,
    private readonly members: MembersService,
    private readonly reading: ReadingService,
    private readonly removal: RemovalService,
    private readonly reported: ReportsService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get('rooms')
  @ApiOperation({
    summary:
      'Your groups and conversations, with the last message and unread count',
    description: 'With off=true you get those you took off your list instead.',
  })
  mine(@Me() me: string, @Query() { off }: MyRoomsDto) {
    return this.rooms.mine(me, off === 'true');
  }

  @Post('rooms')
  @ApiOperation({ summary: 'Make a group; you become its owner' })
  create(@Me() me: string, @Body() dto: CreateRoomDto) {
    return this.rooms.create(me, dto);
  }

  @Get('discover')
  @ApiOperation({ summary: 'Public groups, by activity or by search text' })
  discover(@Me() me: string, @Query() { q }: SearchDto) {
    this.searches.check(me);
    return this.rooms.discover(me, q);
  }

  @Get('invites/:code')
  @ApiOperation({ summary: 'The group behind an invitation link' })
  invitation(@Me() me: string, @Param() { code }: InviteCodeDto) {
    return this.rooms.byInvite(me, code);
  }

  @Post('invites/:code')
  @HttpCode(200)
  @ApiOperation({ summary: 'Join with an invitation link' })
  accept(@Me() me: string, @Param() { code }: InviteCodeDto) {
    return this.rooms.joinByInvite(me, code);
  }

  @Get('rooms/:room')
  @ApiOperation({ summary: 'A group and the people in it' })
  details(@Me() me: string, @Param() { room }: RoomDto) {
    return this.rooms.details(me, room);
  }

  @Patch('rooms/:room')
  @ApiOperation({
    summary: 'Change a group',
    description:
      'Admins can change the name, description and icon, the owner everything.',
  })
  change(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Body() dto: ChangeRoomDto,
  ) {
    return this.rooms.change(me, room, dto);
  }

  @Put('rooms/:room/picture')
  @PictureUpload()
  @PictureBody()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Change the picture of a group (admins)' })
  setPicture(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.rooms.setPicture(me, room, needFile(file));
  }

  @Delete('rooms/:room/picture')
  @ApiOperation({ summary: 'Take the picture of a group away (admins)' })
  removePicture(@Me() me: string, @Param() { room }: RoomDto) {
    return this.rooms.setPicture(me, room, null);
  }

  @Delete('rooms/:room')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a group with all its messages (owner)' })
  remove(@Me() me: string, @Param() { room }: RoomDto) {
    return this.rooms.remove(me, room);
  }

  @Post('rooms/:room/clear')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Delete a chat for yourself',
    description:
      'It leaves your list, and you no longer see what was written so far. Nothing changes for the others, and you stay in a group. It comes back with the next message.',
  })
  clear(@Me() me: string, @Param() { room }: RoomDto) {
    return this.removal.clear(me, room);
  }

  @Post('rooms/:room/join')
  @HttpCode(204)
  @ApiOperation({ summary: 'Join a public group, or one you are invited to' })
  async join(@Me() me: string, @Param() { room }: RoomDto) {
    await this.members.join(room, me);
  }

  @Post('rooms/:room/leave')
  @HttpCode(204)
  @ApiOperation({ summary: 'Leave a group' })
  leave(@Me() me: string, @Param() { room }: RoomDto) {
    return this.members.leave(room, me);
  }

  @Patch('rooms/:room/me')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Which messages to be told about, and whether to keep it on top',
  })
  changeMine(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Body() dto: MyRoomDto,
  ) {
    return this.members.changeMine(room, me, dto);
  }

  @Post('rooms/:room/read')
  @HttpCode(204)
  @ApiOperation({ summary: 'Mark everything in it as read' })
  read(@Me() me: string, @Param() { room }: RoomDto) {
    return this.reading.readAll(me, room);
  }

  @Post('rooms/:room/unread')
  @HttpCode(204)
  @ApiOperation({ summary: 'Mark it as unread, to come back to it' })
  unread(@Me() me: string, @Param() { room }: RoomDto) {
    return this.reading.markUnread(me, room);
  }

  @Put('rooms/:room/timer')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Let new messages disappear after some time',
    description: 'For admins, or either person in a direct conversation.',
  })
  setTimer(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Body() { hours }: TimerDto,
  ) {
    return this.rooms.setTimer(me, room, hours);
  }

  @Patch('rooms/:room/members/:username')
  @ApiOperation({ summary: 'Change a role (owner) or mute someone (admins)' })
  changeMember(
    @Me() me: string,
    @Param() { room, username }: RoomMemberDto,
    @Body() dto: ChangeMemberDto,
  ) {
    return this.members.change(room, me, username, dto);
  }

  @Delete('rooms/:room/members/:username')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove someone, with ban=true for good (admins)' })
  kick(
    @Me() me: string,
    @Param() { room, username }: RoomMemberDto,
    @Query() { ban }: RemoveMemberDto,
  ) {
    return this.members.kick(room, me, username, ban === 'true');
  }

  @Post('rooms/:room/owner')
  @HttpCode(204)
  @ApiOperation({ summary: 'Make someone else the owner' })
  handOver(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Body() { username }: UsernameDto,
  ) {
    return this.members.handOver(room, me, username);
  }

  @Get('rooms/:room/bans')
  @ApiOperation({ summary: 'People who may not come back (admins)' })
  bans(@Me() me: string, @Param() { room }: RoomDto) {
    return this.members.banned(room, me);
  }

  @Delete('rooms/:room/bans/:username')
  @HttpCode(204)
  @ApiOperation({ summary: 'Let someone back in (admins)' })
  unban(@Me() me: string, @Param() { room, username }: RoomMemberDto) {
    return this.members.unban(room, me, username);
  }

  @Get('rooms/:room/invite')
  @ApiOperation({ summary: 'The code of the invitation link (admins)' })
  inviteCode(@Me() me: string, @Param() { room }: RoomDto) {
    return this.members.inviteCode(room, me);
  }

  @Post('rooms/:room/invite')
  @HttpCode(200)
  @ApiOperation({ summary: 'Make a new link; the old one stops working' })
  renewInvite(@Me() me: string, @Param() { room }: RoomDto) {
    return this.members.inviteCode(room, me, true);
  }

  @Post('rooms/:room/invitations')
  @HttpCode(204)
  @ApiOperation({ summary: 'Invite one person by username' })
  invite(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Body() { username }: UsernameDto,
  ) {
    return this.members.invite(room, me, username);
  }

  @Delete('rooms/:room/invitations/me')
  @HttpCode(204)
  @ApiOperation({ summary: 'Turn down an invitation' })
  decline(@Me() me: string, @Param() { room }: RoomDto) {
    return this.notifications.removeInvite(me, room);
  }

  @Get('rooms/:room/pins')
  @ApiOperation({ summary: 'Pinned messages' })
  pins(@Me() me: string, @Param() { room }: RoomDto) {
    return this.reading.pins(me, room);
  }

  @Get('rooms/:room/search')
  @ApiOperation({ summary: 'Find messages by text' })
  search(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Query() { q }: SearchMessagesDto,
  ) {
    this.searches.check(me);
    return this.reading.search(me, room, q);
  }

  @Get('search')
  @ApiOperation({ summary: 'Find messages by text in all your chats' })
  searchAll(@Me() me: string, @Query() { q }: SearchMessagesDto) {
    this.searches.check(me);
    return this.reading.searchAll(me, q);
  }

  @Get('rooms/:room/shared')
  @ApiOperation({
    summary: 'Pictures, documents, links or recordings, newest first',
  })
  shared(
    @Me() me: string,
    @Param() { room }: RoomDto,
    @Query() { kind, before }: SharedDto,
  ) {
    this.searches.check(me);
    return this.reading.shared(me, room, kind, before);
  }

  @Get('rooms/:room/reports')
  @ApiOperation({ summary: 'Reported messages (admins)' })
  reports(@Me() me: string, @Param() { room }: RoomDto) {
    return this.reported.reportsIn(me, room);
  }

  @Delete('rooms/:room/reports/:id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Close a report (admins)' })
  closeReport(@Me() me: string, @Param() { room, id }: RoomReportDto) {
    return this.reported.closeReport(me, room, id);
  }
}
