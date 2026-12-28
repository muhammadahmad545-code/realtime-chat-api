import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Me, ForSignedIn } from '../auth/auth.guard';
import { NotificationsService } from './notifications.service';

@ApiTags('Notifications')
@Controller('notifications')
@ForSignedIn()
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
