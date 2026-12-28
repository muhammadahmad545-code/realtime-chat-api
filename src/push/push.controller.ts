import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard, CurrentSession, Me } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import type { Session } from '../auth/auth.service';
import { PauseDto, QuietHoursDto, SubscribeDto } from './push.dto';
import { PushService } from './push.service';

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('push')
@UseGuards(ThrottlerGuard, AuthGuard)
export class PushController {
  constructor(
    private readonly push: PushService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'What a browser needs to get notifications' })
  settings(@CurrentSession() { id, user }: Session) {
    return this.push.settings(user.username, id);
  }

  @Put()
  @HttpCode(204)
  @ApiOperation({ summary: 'Notify this browser when the website is closed' })
  async subscribe(
    @CurrentSession() session: Session,
    @Body() dto: SubscribeDto,
  ) {
    await this.push.subscribe(session.user.username, session, dto);
    // Signed out in this very moment?
    if (!(await this.auth.isSignedIn(session.id))) {
      await this.push.forgetSessions([session.id]);
    }
  }

  @Delete()
  @HttpCode(204)
  @ApiOperation({ summary: 'No longer notify this browser' })
  unsubscribe(@CurrentSession() { id }: Session) {
    return this.push.forgetSessions([id]);
  }

  @Put('pause')
  @ApiOperation({ summary: 'No notifications on any device for a while' })
  pause(@Me() me: string, @Body() { minutes }: PauseDto) {
    return this.push.pause(me, minutes);
  }

  @Put('quiet')
  @ApiOperation({ summary: 'No notifications at the same hours of every day' })
  quiet(@Me() me: string, @Body() hours: QuietHoursDto) {
    return this.push.setQuietHours(me, hours);
  }

  @Delete('quiet')
  @ApiOperation({ summary: 'Notifications at all hours again' })
  notQuiet(@Me() me: string) {
    return this.push.setQuietHours(me, null);
  }
}
