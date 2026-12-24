import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard, Me } from '../auth/auth.guard';
import { NotificationsService } from './notifications.service';

@ApiTags('Notifications')
@ApiBearerAuth()
@Controller('notifications')
@UseGuards(ThrottlerGuard, AuthGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'Mentions, replies, invitations and reports' })
  list(@Me() me: string) {
    return this.notifications.list(me);
  }

  @Post('read')
  @HttpCode(204)
  @ApiOperation({ summary: 'Mark all as read' })
  read(@Me() me: string) {
    return this.notifications.readAll(me);
  }
}
