import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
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
import { IsISO8601 } from 'class-validator';
import { AuthGuard, Me } from '../auth/auth.guard';
import { MessageIdDto } from '../chat/dto/chat.dto';
import { RemindersService } from './reminders.service';

class ReminderDto {
  @ApiProperty({ example: '2030-01-31T08:00:00.000Z' })
  @IsISO8601({ strict: true }, { message: 'Choose a date and a time' })
  at: string;
}

@ApiTags('Reminders')
@ApiBearerAuth()
@Controller('reminders')
@UseGuards(ThrottlerGuard, AuthGuard)
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  @ApiOperation({ summary: 'Messages you want to be reminded of' })
  list(@Me() me: string) {
    return this.reminders.list(me);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Remind me about this message at a certain time' })
  set(
    @Me() me: string,
    @Param() { id }: MessageIdDto,
    @Body() { at }: ReminderDto,
  ) {
    return this.reminders.set(me, id, at);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove the reminder for a message' })
  remove(@Me() me: string, @Param() { id }: MessageIdDto) {
    return this.reminders.remove(me, id);
  }
}
