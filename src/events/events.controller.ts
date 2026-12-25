import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { IsIn } from 'class-validator';
import { AuthGuard, Me } from '../auth/auth.guard';
import { ANSWERS, Answer } from '../chat/chat.schemas';
import { MessageIdDto } from '../chat/dto/chat.dto';
import { CanBeMissing } from '../common/missing';
import { RoomDto } from '../rooms/rooms.dto';
import { EventsService } from './events.service';

class AnswerDto {
  @ApiProperty({ enum: ANSWERS, required: false })
  @CanBeMissing()
  @IsIn(ANSWERS)
  answer?: Answer;
}

@ApiTags('Events')
@ApiBearerAuth()
@Controller()
@UseGuards(ThrottlerGuard, AuthGuard)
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
    @Param() { id }: MessageIdDto,
    @Body() { answer }: AnswerDto,
  ) {
    return this.events.answer(me, id, answer);
  }

  @Post('events/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an event (whoever made it, or admins)' })
  cancel(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.events.cancel(me, id);
  }
}
