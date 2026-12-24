import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ThrottlerGuard } from '@nestjs/throttler';
import { AuthGuard, Me } from '../auth/auth.guard';
import { ChangeLaterDto, LaterIdDto, SendLaterDto } from './later.dto';
import { LaterService } from './later.service';

@ApiTags('Messages for later')
@ApiBearerAuth()
@Controller('later')
@UseGuards(ThrottlerGuard, AuthGuard)
export class LaterController {
  constructor(private readonly later: LaterService) {}

  @Get()
  @ApiOperation({
    summary: 'Your messages that wait to be sent, soonest first',
  })
  list(@Me() me: string) {
    return this.later.list(me);
  }

  @Post()
  @ApiOperation({ summary: 'Write a message now that is sent at a later time' })
  add(@Me() me: string, @Body() dto: SendLaterDto) {
    return this.later.add(me, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change its text or time' })
  change(
    @Me() me: string,
    @Param() { id }: LaterIdDto,
    @Body() dto: ChangeLaterDto,
  ) {
    return this.later.change(me, id, dto);
  }

  @Post(':id/send')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send it right away' })
  send(@Me() me: string, @Param() { id }: LaterIdDto) {
    return this.later.sendNow(me, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete it without sending' })
  remove(@Me() me: string, @Param() { id }: LaterIdDto) {
    return this.later.remove(me, id);
  }
}
