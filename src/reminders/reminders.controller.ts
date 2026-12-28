import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Me, ForSignedIn } from '../auth/auth.guard';
import { RemindersService } from './reminders.service';
import { IdDto } from '../common/rules';
import { ReminderDto } from './reminders.dto';

@ApiTags('Reminders')
@Controller('reminders')
@ForSignedIn()
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  @Get()
  @ApiOperation({ summary: 'Messages you want to be reminded of' })
  list(@Me() me: string) {
    return this.reminders.list(me);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Remind me about this message at a certain time' })
  set(@Me() me: string, @Param() { id }: IdDto, @Body() { at }: ReminderDto) {
    return this.reminders.set(me, id, at);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove the reminder for a message' })
  remove(@Me() me: string, @Param() { id }: IdDto) {
    return this.reminders.remove(me, id);
  }
}
