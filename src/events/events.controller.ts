import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ForSignedIn, Me } from '../auth/auth.guard';
import { IdDto } from '../common/rules';
import { RoomDto } from '../rooms/rooms.dto';
import { AnswerDto } from './events.dto';
import { EventsService } from './events.service';

@ApiTags('Events')
@Controller()
@ForSignedIn()
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @Get('events')
  @ApiOperation({ summary: 'What is coming up in all your chats' })
  all(@Me() me: string) {
    return this.events.upcoming(me);
  }

  @Get('rooms/:room/events')
  @ApiOperation({ summary: 'What is coming up in one chat' })
  inRoom(@Me() me: string, @Param() { room }: RoomDto) {
    return this.events.upcoming(me, room);
  }

  @Put('events/:id/answer')
  @ApiOperation({
    summary: 'Say whether you come, or take your answer back',
  })
  answer(
    @Me() me: string,
    @Param() { id }: IdDto,
    @Body() { answer }: AnswerDto,
  ) {
    return this.events.answer(me, id, answer);
  }

  @Post('events/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an event (whoever made it, or admins)' })
  cancel(@Me() me: string, @Param() { id }: IdDto) {
    return this.events.cancel(me, id);
  }
}
